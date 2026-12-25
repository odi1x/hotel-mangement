/* global process */
import { createHash, randomBytes } from 'node:crypto';
import prisma from '../../prisma.js';
import { cors, verifyToken } from '../../utils.js';
import { assertPublicCalendarUrl } from './ical.js';
import { buildApartmentICalendar, syncCalendarConnection } from './calendar-sync.js';

const allowLocalUrls = () => process.env.ALLOW_LOCAL_CALENDAR_URLS === 'true';
const calendarUrlHash = (url) => createHash('sha256').update(url).digest('hex');

async function tenantCalendarEvents(userId) {
  const historyStart = new Date(Date.now() - 400 * 86400000);
  const events = await prisma.calendarEvent.findMany({
    where: { userId, status: 'active', endDate: { gte: historyStart } },
    include: { connection: { select: { platform: true } } },
    orderBy: { startDate: 'asc' },
    take: 2000,
  });
  return events.map((event) => ({
    id: event.id,
    apartmentId: event.apartmentId,
    connectionId: event.connectionId,
    externalUid: event.externalUid,
    platform: event.connection.platform,
    summary: event.summary,
    description: event.description,
    startDate: event.startDate,
    endDate: event.endDate,
    status: event.status,
    lastSeenAt: event.lastSeenAt,
    matchedBookingId: event.matchedBookingId || null,
  }));
}

export default async function handler(req, res) {
  if (cors(req, res)) return;

  // Public, revocable iCal export. No authentication header is needed because
  // platforms subscribe with this secret URL; no guest or financial fields
  // are included in the generated feed.
  if (req.method === 'GET' && req.query.action === 'calendar-export' && req.query.token) {
    try {
      const apartment = await prisma.apartment.findFirst({
        where: { calendarExportToken: String(req.query.token) },
        select: { id: true },
      });
      if (!apartment) return res.status(404).json({ message: 'Calendar feed not found' });
      const result = await buildApartmentICalendar(apartment.id);
      res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
      res.setHeader('Content-Disposition', `inline; filename="rent-flow-${apartment.id}.ics"`);
      res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
      return res.status(200).send(result.calendar);
    } catch (error) {
      console.error('Calendar export failed:', error);
      return res.status(500).json({ message: 'Calendar export failed' });
    }
  }

  const user = verifyToken(req);
  if (!user) return res.status(401).json({ message: 'Unauthorized' });
  const targetUserId = user.adminId || user.userId;

  try {
    if (req.method === 'GET' && req.query.action === 'calendar-events') {
      return res.status(200).json(await tenantCalendarEvents(targetUserId));
    }

    // Manual availability blocks are read by every signed-in user (the
    // availability grids need them); creating/removing them stays owner-only.
    if (req.method === 'GET' && req.query.action === 'calendar-blocks') {
      const blocks = await prisma.availabilityBlock.findMany({
        where: { userId: targetUserId, endDate: { gte: new Date(Date.now() - 400 * 86400000) } },
        orderBy: { startDate: 'asc' },
        take: 1000,
      });
      return res.status(200).json(blocks);
    }

    // Connection credentials and synchronization controls are owner-only.
    if (user.role !== 'admin' && !user.isAdminMaster) {
      return res.status(403).json({ message: 'Forbidden' });
    }

    if (req.method === 'GET') {
      const [connections, conflicts, tokens, events] = await Promise.all([
        prisma.calendarConnection.findMany({
          where: { userId: targetUserId },
          include: {
            apartment: { select: { id: true, name: true } },
            _count: { select: { events: true } },
          },
          orderBy: { createdAt: 'asc' },
        }),
        prisma.calendarConflict.findMany({
          where: { userId: targetUserId, status: 'open' },
          include: {
            apartment: { select: { id: true, name: true } },
            connection: { select: { id: true, platform: true } },
            event: { select: { id: true, summary: true, externalUid: true } },
          },
          orderBy: { createdAt: 'desc' },
          take: 100,
        }),
        prisma.apartment.findMany({
          where: { userId: targetUserId },
          select: { id: true, calendarExportToken: true },
        }),
        tenantCalendarEvents(targetUserId),
      ]);
      return res.status(200).json({
        connections,
        conflicts,
        events,
        exportTokens: Object.fromEntries(tokens.map((item) => [item.id, item.calendarExportToken])),
      });
    }

    if (req.method === 'POST') {
      let body = req.body || {};
      if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch { body = {}; }
      }

      if (body.action === 'sync') {
        const connection = await prisma.calendarConnection.findFirst({
          where: { id: body.id, userId: targetUserId },
          select: { id: true },
        });
        if (!connection) return res.status(404).json({ message: 'اتصال التقويم غير موجود' });
        const result = await syncCalendarConnection(connection.id);
        const status = result.ok ? 200 : result.code === 'SYNC_IN_PROGRESS' ? 409 : 502;
        return res.status(status).json(result);
      }

      if (body.action === 'export-token') {
        const apartment = await prisma.apartment.findFirst({
          where: { id: body.apartmentId, userId: targetUserId },
          select: { id: true, calendarExportToken: true },
        });
        if (!apartment) return res.status(404).json({ message: 'الوحدة غير موجودة' });
        const token = body.rotate || !apartment.calendarExportToken
          ? randomBytes(32).toString('base64url')
          : apartment.calendarExportToken;
        await prisma.apartment.update({ where: { id: apartment.id }, data: { calendarExportToken: token } });
        return res.status(200).json({ apartmentId: apartment.id, token });
      }

      if (body.action === 'resolve-conflict') {
        const conflict = await prisma.calendarConflict.findFirst({
          where: { id: body.conflictId, userId: targetUserId, status: 'open' },
          select: { id: true },
        });
        if (!conflict) return res.status(404).json({ message: 'التعارض غير موجود' });
        const updated = await prisma.calendarConflict.update({
          where: { id: conflict.id },
          data: { status: 'acknowledged', resolvedAt: new Date() },
        });
        return res.status(200).json(updated);
      }

      // Explicit "this imported event is the same stay as that booking".
      // The link survives later syncs; the event stays for source tracking
      // but stops rendering, exporting, and conflicting separately.
      if (body.action === 'match-event') {
        const { eventId, bookingId } = body;
        if (!eventId) return res.status(400).json({ message: 'الحدث مطلوب' });
        const event = await prisma.calendarEvent.findFirst({
          where: { id: eventId, userId: targetUserId },
          select: { id: true, apartmentId: true },
        });
        if (!event) return res.status(404).json({ message: 'الحدث غير موجود' });

        if (!bookingId) {
          const updated = await prisma.calendarEvent.update({
            where: { id: event.id },
            data: { matchedBookingId: null },
          });
          return res.status(200).json(updated);
        }

        const booking = await prisma.booking.findFirst({
          where: { id: bookingId, userId: targetUserId, apartmentId: event.apartmentId },
          select: { id: true },
        });
        if (!booking) return res.status(404).json({ message: 'الحجز غير موجود لهذه الوحدة' });

        const [updated] = await prisma.$transaction([
          prisma.calendarEvent.update({
            where: { id: event.id },
            data: { matchedBookingId: booking.id },
          }),
          prisma.calendarConflict.updateMany({
            where: {
              eventId: event.id,
              status: { in: ['open', 'acknowledged'] },
              blockerType: 'booking',
              blockerId: booking.id,
            },
            data: { status: 'resolved', resolvedAt: new Date() },
          }),
        ]);
        return res.status(200).json(updated);
      }

      // Sync-stale: refresh any enabled connection whose last sync is older
      // than ~10 minutes (or never synced), capped at 3 per request so a
      // single client poll can't burst every platform at once.
      if (body.action === 'sync-stale') {
        const staleSince = new Date(Date.now() - 10 * 60 * 1000);
        const connections = await prisma.calendarConnection.findMany({
          where: {
            userId: targetUserId,
            enabled: true,
            OR: [
              { lastSyncAt: null },
              { lastSyncAt: { lt: staleSince } },
            ],
          },
          select: { id: true },
          // Nulls first: a connection that never completed a sync is the
          // stalest of all (Postgres defaults to NULLS LAST on ASC).
          orderBy: [{ lastSyncAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }],
          take: 3,
        });
        const results = [];
        for (const connection of connections) {
          results.push(await syncCalendarConnection(connection.id));
        }
        return res.status(200).json({
          total: results.length,
          succeeded: results.filter((result) => result.ok).length,
          failed: results.filter((result) => !result.ok).length,
          results,
        });
      }

      // Manual availability block: closes dates everywhere (grids, exports,
      // public link, new bookings) without touching guests or money.
      if (body.action === 'create-block') {
        const { apartmentId, startDate, endDate, reason } = body;
        if (!apartmentId || !startDate || !endDate) {
          return res.status(400).json({ message: 'الوحدة وتاريخا الوصول والمغادرة مطلوبة' });
        }
        const startStr = String(startDate).split('T')[0];
        const endStr = String(endDate).split('T')[0];
        if (!/^\d{4}-\d{2}-\d{2}$/.test(startStr) || !/^\d{4}-\d{2}-\d{2}$/.test(endStr)) {
          return res.status(400).json({ message: 'صيغة التاريخ غير صحيحة' });
        }
        const start = new Date(`${startStr}T12:00:00.000Z`);
        const end = new Date(`${endStr}T12:00:00.000Z`);
        if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
          return res.status(400).json({ message: 'تاريخ المغادرة يجب أن يكون بعد تاريخ الوصول' });
        }
        const apartment = await prisma.apartment.findFirst({
          where: { id: apartmentId, userId: targetUserId },
          select: { id: true },
        });
        if (!apartment) return res.status(404).json({ message: 'الوحدة غير موجودة' });

        const queryStart = new Date(`${startStr}T23:59:59.999Z`);
        const queryEnd = new Date(`${endStr}T00:00:00.000Z`);
        const [bookingOverlap, eventOverlap, blockOverlap] = await Promise.all([
          prisma.booking.count({
            where: {
              apartmentId,
              status: { notIn: ['checked_out_early', 'cancelled'] },
              AND: [{ startDate: { lt: queryEnd } }, { endDate: { gt: queryStart } }],
            },
          }),
          prisma.calendarEvent.count({
            where: {
              apartmentId,
              status: 'active',
              matchedBookingId: null,
              AND: [{ startDate: { lt: queryEnd } }, { endDate: { gt: queryStart } }],
            },
          }),
          prisma.availabilityBlock.count({
            where: { apartmentId, AND: [{ startDate: { lt: queryEnd } }, { endDate: { gt: queryStart } }] },
          }),
        ]);
        if (bookingOverlap + eventOverlap + blockOverlap > 0) {
          return res.status(409).json({ message: 'هذه الفترة متداخلة مع حجز أو حدث أو حظر قائم' });
        }

        const block = await prisma.availabilityBlock.create({
          data: {
            userId: targetUserId,
            apartmentId,
            startDate: start,
            endDate: end,
            reason: reason ? String(reason).trim().slice(0, 300) || null : null,
          },
        });
        return res.status(201).json(block);
      }

      const { apartmentId, importUrl, enabled = true } = body;
      const platform = String(body.platform || '').trim().slice(0, 80);
      if (!apartmentId || !platform || !importUrl) {
        return res.status(400).json({ message: 'الوحدة والمنصة ورابط التقويم مطلوبة' });
      }
      const apartment = await prisma.apartment.findFirst({
        where: { id: apartmentId, userId: targetUserId },
        select: { id: true },
      });
      if (!apartment) return res.status(404).json({ message: 'الوحدة غير موجودة' });

      let normalizedUrl;
      try {
        normalizedUrl = assertPublicCalendarUrl(importUrl, { allowLocal: allowLocalUrls() }).toString();
      } catch (error) {
        return res.status(400).json({ message: error.message || 'رابط التقويم غير صالح' });
      }
      const importUrlHash = calendarUrlHash(normalizedUrl);
      const duplicate = await prisma.calendarConnection.findFirst({
        where: { apartmentId, importUrlHash },
        select: { id: true },
      });
      if (duplicate) return res.status(409).json({ message: 'هذا الرابط مضاف لهذه الوحدة بالفعل' });

      const connection = await prisma.calendarConnection.create({
        data: { userId: targetUserId, apartmentId, platform, importUrl: normalizedUrl, importUrlHash, enabled: enabled !== false },
        include: { apartment: { select: { id: true, name: true } } },
      });
      return res.status(201).json(connection);
    }

    if (req.method === 'PUT') {
      const { id, enabled } = req.body || {};
      const existing = await prisma.calendarConnection.findFirst({
        where: { id, userId: targetUserId },
      });
      if (!existing) return res.status(404).json({ message: 'اتصال التقويم غير موجود' });

      const data = {};
      if (req.body.platform !== undefined) {
        const platform = String(req.body.platform).trim().slice(0, 80);
        if (!platform) return res.status(400).json({ message: 'اسم المنصة مطلوب' });
        data.platform = platform;
      }
      if (enabled !== undefined) data.enabled = enabled === true;
      if (req.body.importUrl !== undefined) {
        try {
          data.importUrl = assertPublicCalendarUrl(req.body.importUrl, { allowLocal: allowLocalUrls() }).toString();
        } catch (error) {
          return res.status(400).json({ message: error.message || 'رابط التقويم غير صالح' });
        }
        data.importUrlHash = calendarUrlHash(data.importUrl);
        const duplicate = await prisma.calendarConnection.findFirst({
          where: { apartmentId: existing.apartmentId, importUrlHash: data.importUrlHash, id: { not: existing.id } },
          select: { id: true },
        });
        if (duplicate) return res.status(409).json({ message: 'هذا الرابط مضاف لهذه الوحدة بالفعل' });
      }
      const updated = await prisma.calendarConnection.update({
        where: { id },
        data,
        include: { apartment: { select: { id: true, name: true } } },
      });
      return res.status(200).json(updated);
    }

    if (req.method === 'DELETE') {
      if (req.query.action === 'calendar-blocks') {
        const block = await prisma.availabilityBlock.findFirst({
          where: { id: req.query.id, userId: targetUserId },
          select: { id: true },
        });
        if (!block) return res.status(404).json({ message: 'الحظر غير موجود' });
        await prisma.availabilityBlock.delete({ where: { id: block.id } });
        return res.status(204).end();
      }

      const existing = await prisma.calendarConnection.findFirst({
        where: { id: req.query.id, userId: targetUserId },
        select: { id: true },
      });
      if (!existing) return res.status(404).json({ message: 'اتصال التقويم غير موجود' });
      await prisma.calendarConnection.delete({ where: { id: existing.id } });
      return res.status(204).end();
    }

    return res.status(405).json({ message: 'Method Not Allowed' });
  } catch (error) {
    if (error?.code === 'P2002') return res.status(409).json({ message: 'هذا الرابط مضاف لهذه الوحدة بالفعل' });
    console.error('Calendar API error:', error);
    return res.status(500).json({ message: 'Internal Server Error' });
  }
}
