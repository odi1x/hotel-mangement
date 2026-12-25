import authHandler from './api/auth.js';
import apartmentsHandler from './api/apartments.js';
import bookingsHandler from './api/bookings.js';
import licensesHandler from './api/licenses.js';
import notificationsHandler from './api/notifications.js';
import dailyCronHandler from './api/cron/daily.js';
import analyticsHandler from './api/analytics.js';
import staffHandler from './api/staff.js';
import adminResourcesHandler from './api/admin-resources.js';
import publicHandler from './api/public.js';
import paymentsHandler from './api/payments.js';

// Wrap a Vercel-style handler so a thrown/rejected error becomes a clean 500
// instead of crashing the Node process.
export const adaptHandler = (handler) => (req, res) => {
  Promise.resolve(handler(req, res)).catch((err) => {
    console.error('[api] handler error:', err && err.message ? err.message : err);
    if (!res.headersSent) res.status(500).json({ message: 'Internal Server Error' });
  });
};

// Mount every API route onto an Express app. Shared by local-server.js (dev) and
// server.js (Railway) so the two entry points can never drift apart.
export function mountApiRoutes(app) {
  app.all('/api/auth', adaptHandler(authHandler));
  app.all('/api/apartments', adaptHandler(apartmentsHandler));
  app.all('/api/bookings', adaptHandler(bookingsHandler));
  app.all('/api/licenses', adaptHandler(licensesHandler));
  app.all('/api/notifications', adaptHandler(notificationsHandler));
  app.all('/api/cron/daily', adaptHandler(dailyCronHandler));
  app.all('/api/analytics', adaptHandler(analyticsHandler));
  app.all('/api/staff', adaptHandler(staffHandler));
  app.all('/api/admin-resources', adaptHandler(adminResourcesHandler));
  app.all('/api/public', adaptHandler(publicHandler));
  app.all('/api/payments', adaptHandler(paymentsHandler));
}