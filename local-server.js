/* global process */
import express from 'express';
import cors from 'cors';
import 'dotenv/config';
import { mountApiRoutes } from './api-routes.js';
import { syncAllCalendarConnections } from './server/calendar/calendar-sync.js';

// Local-dev safety net: Node 24 exits on unhandled rejections by default, so
// a single stray async DB error would kill the whole server (and every request
// behind it would 502). Log instead of crash so the dev server stays up.
process.on('unhandledRejection', (reason) => {
    console.error('[local-server] unhandled rejection:', reason && reason.message ? reason.message : reason);
});
process.on('uncaughtException', (err) => {
    console.error('[local-server] uncaught exception:', err && err.message ? err.message : err);
});

const app = express();
app.use(cors());
app.use(express.json());

// Route setup is shared with server.js (Railway) so dev and prod never drift.
mountApiRoutes(app);

const calendarTimer = setInterval(() => {
    syncAllCalendarConnections().catch((error) => console.error('Local calendar sync failed:', error));
}, 15 * 60 * 1000);
calendarTimer.unref();

const PORT = 3001;
app.listen(PORT, () => {
    console.log(`Local dev API server running at http://localhost:${PORT}`);
});