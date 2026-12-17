/* global process */
import { cors } from '../../utils.js';
import { syncAllCalendarConnections } from '../lib/calendar-sync.js';

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  if (cors(req, res)) return;
  const secret = process.env.CRON_SECRET;
  if (!secret) return res.status(500).json({ message: 'CRON_SECRET is not configured on the server' });
  if (req.headers.authorization !== `Bearer ${secret}`) {
    return res.status(401).json({ message: 'Unauthorized cron request' });
  }

  try {
    const result = await syncAllCalendarConnections();
    return res.status(200).json({ message: 'Calendar synchronization completed', ...result });
  } catch (error) {
    console.error('Calendar cron failed:', error);
    return res.status(500).json({ message: 'Calendar synchronization failed' });
  }
}
