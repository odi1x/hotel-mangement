/* global process */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { mountApiRoutes } from './api-routes.js';
import { syncAllCalendarConnections } from './server/calendar/calendar-sync.js';
import dailyCronHandler from './api/cron/daily.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(__dirname, 'dist');

// Production entry point (Railway). On any uncaught exception or unhandled
// rejection, log and exit so the platform restarts a clean process — unlike
// local-server.js, which logs and stays up for development.
process.on('uncaughtException', (err) => {
  console.error('[server] uncaught exception:', err);
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  console.error('[server] unhandled rejection:', reason);
  process.exit(1);
});

const app = express();
app.use(cors());
// The app only posts small JSON (bookings, payments, settings; profile pictures
// are ImageKit URLs, never base64), so 1mb is a safe explicit ceiling that still
// blocks oversized/abusive bodies.
app.use(express.json({ limit: '1mb' }));

mountApiRoutes(app);

// Health check for Railway — no DB access, so it answers even before the database
// is reachable or the scheduler has run.
app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok', uptime: Math.round(process.uptime()) });
});

// Static frontend build (produced by `npm run build`).
app.use(express.static(distDir));

// SPA fallback: serve index.html for any non-/api GET so client-side routes
// resolve on hard refresh. API routes and real 404s fall through untouched.
app.use((req, res, next) => {
  if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
  res.sendFile(path.join(distDir, 'index.html'));
});

// --- Scheduled jobs (skipped entirely when DISABLE_SCHEDULER=true, e.g. smoke tests) ---
if (process.env.DISABLE_SCHEDULER !== 'true') {
  // Calendar sync every 15 minutes. The in-flight guard prevents overlap within
  // this process; the DB sync lease is a second layer for multi-instance safety.
  let syncInFlight = false;
  const runCalendarSync = async () => {
    if (syncInFlight) {
      console.log('[server] calendar sync skipped — previous sync still running');
      return;
    }
    syncInFlight = true;
    try {
      await syncAllCalendarConnections();
    } catch (error) {
      console.error('[server] calendar sync failed:', error && error.message ? error.message : error);
    } finally {
      syncInFlight = false;
    }
  };
  setInterval(runCalendarSync, 15 * 60 * 1000).unref();

  // Daily job once a day at 05:00 UTC, reusing the existing cron handler via a
  // minimal synthetic request/response so the logic is not duplicated.
  const runDailyJob = async () => {
    const req = {
      method: 'GET',
      headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
      query: {},
      body: {},
    };
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) {
        console.log('[server] daily job done:', this.statusCode, JSON.stringify((body && body.processed) || body));
        return this;
      },
    };
    try {
      await dailyCronHandler(req, res);
    } catch (error) {
      console.error('[server] daily job threw:', error && error.message ? error.message : error);
    }
  };
  const scheduleDaily = () => {
    const now = new Date();
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 5, 0, 0, 0));
    if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
    const msUntil = next.getTime() - now.getTime();
    console.log(`[server] daily job scheduled in ${Math.round(msUntil / 60000)} min (05:00 UTC)`);
    setTimeout(async () => {
      await runDailyJob();
      scheduleDaily();
    }, msUntil).unref();
  };
  scheduleDaily();
}

const port = Number(process.env.PORT) || 3000;
app.listen(port, '0.0.0.0', () => {
  console.log(`[server] RentFlow listening on 0.0.0.0:${port} (scheduler ${process.env.DISABLE_SCHEDULER === 'true' ? 'off' : 'on'})`);
});