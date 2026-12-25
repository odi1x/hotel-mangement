/* global process, Buffer */
import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';
import prismaClient from '../../prisma.js';
import { notify as notifyClient } from '../../notify.js';
import {
  assertPublicCalendarUrl,
  buildICalendar,
  isPrivateNetworkAddress,
  parseICalendar,
} from './ical.js';
import { OWN_CALENDAR_UID_PREFIX, planCalendarSync } from './calendar-plan.js';

// Alias so the module helpers below keep using `prisma`; syncCalendarConnection
// shadows it with an injectable double for tests.
const prisma = prismaClient;

const MAX_FEED_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15000;
const SYNC_LEASE_MS = 120000;
const NON_BLOCKING_BOOKING_STATUSES = ['cancelled', 'checked_out_early', 'pending'];

function errorMessage(error) {
  if (error?.name === 'AbortError') return 'انتهت مهلة تحميل التقويم؛ لم تتغير أي تواريخ';
  return String(error?.message || 'تعذرت مزامنة التقويم').slice(0, 1000);
}

async function assertResolvablePublicUrl(value, allowLocal, lookupImpl) {
  const url = assertPublicCalendarUrl(value, { allowLocal });
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(hostname)) return { url, addresses: [{ address: hostname, family: isIP(hostname) }] };
  let addresses;
  try {
    addresses = await lookupImpl(hostname, { all: true, verbatim: true });
  } catch {
    throw new Error('تعذر الوصول إلى نطاق رابط التقويم');
  }
  if (!allowLocal && addresses.some((entry) => isPrivateNetworkAddress(entry.address))) {
    throw new Error('رابط التقويم يجب أن يشير إلى خدمة عامة');
  }
  return { url, addresses };
}

function createPinnedDispatcher(addresses) {
  return new Agent({
    connect: {
      // Undici uses this lookup for the actual socket. Returning the same
      // addresses validated above closes the DNS-rebinding window.
      lookup: (_hostname, options, callback) => {
        if (options?.all) return callback(null, addresses);
        const selected = addresses.find((entry) => entry.family === options?.family) || addresses[0];
        return callback(null, selected.address, selected.family);
      },
    },
  });
}

async function readLimitedBody(response, maxBytes) {
  if (!response.body?.getReader) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error('ملف التقويم أكبر من الحد المسموح');
    return text;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('ملف التقويم أكبر من الحد المسموح');
      }
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    try { await reader.cancel(); } catch { /* already closed */ }
    throw error;
  }
  return Buffer.concat(chunks, total).toString('utf8');
}

export async function downloadCalendar(importUrl, {
  fetchImpl = undiciFetch,
  lookupImpl = lookup,
  allowLocal = false,
  timeoutMs = FETCH_TIMEOUT_MS,
  maxBytes = MAX_FEED_BYTES,
  metrics = null,
} = {}) {
  let current = await assertResolvablePublicUrl(importUrl, allowLocal, lookupImpl);

  for (let redirects = 0; redirects < 4; redirects++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const dispatcher = createPinnedDispatcher(current.addresses);
    try {
      const response = await fetchImpl(current.url, {
        redirect: 'manual',
        signal: controller.signal,
        dispatcher,
        headers: {
          Accept: 'text/calendar, text/plain;q=0.9, */*;q=0.5',
          'User-Agent': 'RentFlow-Calendar-Sync/1.0',
          // Ask intermediate CDN/proxy caches to revalidate with the platform
          // origin instead of serving a stale snapshot — a cached feed that
          // still contains a released block keeps our dates closed.
          'Cache-Control': 'no-cache',
        },
      });

      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        if (!location) throw new Error('خدمة التقويم أرجعت تحويلاً غير صالح');
        current = await assertResolvablePublicUrl(new URL(location, current.url).toString(), allowLocal, lookupImpl);
        continue;
      }
      if (!response.ok) throw new Error(`خدمة التقويم رفضت الطلب (${response.status})`);

      const declaredSize = Number(response.headers.get('content-length') || 0);
      if (declaredSize > maxBytes) throw new Error('ملف التقويم أكبر من الحد المسموح');
      // The same abort timer covers BOTH headers and the streamed body.
      const text = await readLimitedBody(response, maxBytes);
      if (metrics) {
        metrics.httpStatus = response.status;
        metrics.etag = response.headers.get('etag');
        metrics.lastModified = response.headers.get('last-modified');
        metrics.payloadBytes = Buffer.byteLength(text, 'utf8');
      }
      return text;
    } finally {
      clearTimeout(timeout);
      await dispatcher.destroy();
    }
  }

  throw new Error('عدد تحويلات رابط التقويم تجاوز الحد المسموح');
}

function conflictMessage(platform, conflict) {
  const label = conflict.blockerLabel || (
    conflict.blockerType === 'booking' ? 'حجز يدوي'
      : conflict.blockerType === 'block' ? 'حظر يدوي'
      : 'حجز خارجي آخر'
  );
  const verb = conflict.blockerType === 'event' ? 'الحدث يتقاطع مع' : 'الحجز المستورد يتقاطع مع';
  return `تعارض في ${platform}: ${verb} ${label}. التواريخ ما زالت مغلقة للمراجعة.`;
}

/** Synchronize one feed. Existing events are untouched on any fetch/parse error. */
export async function syncCalendarConnection(connectionId, options = {}) {
  // Injectable doubles for tests (options.prisma / options.notify). Production
  // passes neither, so these resolve to the real modules — behavior unchanged.
  const prisma = options.prisma || prismaClient;
  const notify = options.notify || notifyClient;
  const connection = await prisma.calendarConnection.findUnique({
    where: { id: connectionId },
    include: { apartment: { select: { id: true, name: true } } },
  });
  if (!connection) return { ok: false, connectionId, error: 'اتصال التقويم غير موجود' };
  if (!connection.enabled) return { ok: false, connectionId, error: 'اتصال التقويم معطّل' };

  const now = options.now || new Date();
  const leaseToken = randomUUID();
  const acquired = await prisma.calendarConnection.updateMany({
    where: {
      id: connectionId,
      enabled: true,
      OR: [{ syncLeaseUntil: null }, { syncLeaseUntil: { lt: now } }],
    },
    data: {
      syncLeaseToken: leaseToken,
      syncLeaseUntil: new Date(now.getTime() + SYNC_LEASE_MS),
      lastSyncAt: now,
    },
  });
  if (acquired.count !== 1) {
    return { ok: false, code: 'SYNC_IN_PROGRESS', connectionId, error: 'هذه المنصة تتم مزامنتها بالفعل' };
  }

  try {
    const metrics = {};
    const downloadStart = Date.now();
    const text = await downloadCalendar(connection.importUrl, {
      fetchImpl: options.fetchImpl || undiciFetch,
      lookupImpl: options.lookupImpl || lookup,
      allowLocal: options.allowLocal ?? process.env.ALLOW_LOCAL_CALENDAR_URLS === 'true',
      metrics,
    });
    const downloadMs = Date.now() - downloadStart;

    const parseStart = Date.now();
    const parsed = parseICalendar(text);
    const parseMs = Date.now() - parseStart;

    // If another worker took over the lease while the feed was downloading,
    // discard this older snapshot instead of committing it over newer data.
    const lease = await prisma.calendarConnection.findFirst({
      where: { id: connectionId, syncLeaseToken: leaseToken },
      select: { id: true },
    });
    if (!lease) {
      const error = new Error('تم تجاوز نتيجة مزامنة أقدم؛ لم تتغير أي تواريخ');
      error.code = 'SYNC_LOST';
      throw error;
    }

    const [existingEvents, bookings, otherEvents, manualBlocks] = await Promise.all([
      prisma.calendarEvent.findMany({ where: { connectionId } }),
      prisma.booking.findMany({
        where: { apartmentId: connection.apartmentId, status: { notIn: NON_BLOCKING_BOOKING_STATUSES } },
        select: { id: true, startDate: true, endDate: true, source: true, residentName: true },
      }),
      prisma.calendarEvent.findMany({
        where: { apartmentId: connection.apartmentId, connectionId: { not: connectionId }, status: 'active' },
        include: { connection: { select: { platform: true } } },
      }),
      prisma.availabilityBlock.findMany({
        where: { apartmentId: connection.apartmentId, endDate: { gte: now } },
        select: { id: true, startDate: true, endDate: true, reason: true },
      }),
    ]);

    // A booking already linked to an event of THIS connection is represented
    // by that event; counting it as a separate blocker would double-report
    // the same stay as a conflict.
    const matchedBookingIds = new Set(
      existingEvents.filter((event) => event.matchedBookingId).map((event) => event.matchedBookingId)
    );

    const externalBlockers = [
      ...bookings
        .filter((booking) => !matchedBookingIds.has(booking.id))
        .map((booking) => ({
          id: booking.id,
          kind: 'booking',
          label: `${booking.source || 'حجز يدوي'} — ${booking.residentName || 'نزيل'}`,
          startDate: booking.startDate,
          endDate: booking.endDate,
        })),
      ...otherEvents.map((event) => ({
        id: event.id,
        kind: 'event',
        label: `${event.connection.platform}: ${event.summary || 'حجز خارجي'}`,
        startDate: event.startDate,
        endDate: event.endDate,
      })),
      ...manualBlocks.map((block) => ({
        id: block.id,
        kind: 'block',
        label: block.reason ? `حظر يدوي — ${block.reason}` : 'حظر يدوي',
        startDate: block.startDate,
        endDate: block.endDate,
      })),
    ];

    const planStart = Date.now();
    const plan = planCalendarSync({
      incoming: parsed.events,
      existingEvents,
      externalBlockers,
      now,
      initialSkipped: parsed.skipped,
    });
    const planMs = Date.now() - planStart;

    const conflictsByUid = new Map();
    for (const conflict of plan.conflicts) {
      if (!conflictsByUid.has(conflict.uid)) conflictsByUid.set(conflict.uid, []);
      conflictsByUid.get(conflict.uid).push(conflict);
    }

    const newConflictNotifications = [];
    const txStart = Date.now();
    await prisma.$transaction(async (tx) => {
      const savedByUid = new Map();
      for (const operation of plan.upserts) {
        const saved = await tx.calendarEvent.upsert({
          where: { connectionId_externalUid: { connectionId, externalUid: operation.uid } },
          create: {
            userId: connection.userId,
            apartmentId: connection.apartmentId,
            connectionId,
            ...operation.data,
          },
          update: operation.data,
        });
        savedByUid.set(operation.uid, saved);
      }

      for (const operation of plan.missing) {
        await tx.calendarEvent.update({ where: { id: operation.existingId }, data: operation.data });
        if (operation.data.status === 'cancelled') {
          await tx.calendarConflict.updateMany({
            where: { eventId: operation.existingId, status: { in: ['open', 'acknowledged'] } },
            data: { status: 'resolved', resolvedAt: now },
          });
        }
      }

      for (const [uid, event] of savedByUid) {
        const desired = conflictsByUid.get(uid) || [];
        const desiredKeys = desired.map((conflict) => `${event.id}:${conflict.blockerType}:${conflict.blockerId}`);
        await tx.calendarConflict.updateMany({
          where: {
            eventId: event.id,
            status: { in: ['open', 'acknowledged'] },
            ...(desiredKeys.length ? { dedupeKey: { notIn: desiredKeys } } : {}),
          },
          data: { status: 'resolved', resolvedAt: now },
        });

        for (const conflict of desired) {
          const dedupeKey = `${event.id}:${conflict.blockerType}:${conflict.blockerId}`;
          const message = conflictMessage(connection.platform, conflict);
          const existing = await tx.calendarConflict.findUnique({ where: { dedupeKey } });
          if (!existing) {
            const created = await tx.calendarConflict.create({
              data: {
                dedupeKey,
                userId: connection.userId,
                apartmentId: connection.apartmentId,
                connectionId,
                eventId: event.id,
                blockerType: conflict.blockerType,
                blockerId: conflict.blockerId,
                startDate: conflict.startDate,
                endDate: conflict.endDate,
                message,
              },
            });
            newConflictNotifications.push(created);
          } else {
            const reopened = existing.status === 'resolved';
            const updated = await tx.calendarConflict.update({
              where: { id: existing.id },
              data: {
                startDate: conflict.startDate,
                endDate: conflict.endDate,
                message,
                ...(reopened ? { status: 'open', resolvedAt: null } : {}),
              },
            });
            if (reopened) newConflictNotifications.push(updated);
          }
        }
      }

      const result = {
        ...plan.counts,
        skipped: plan.skipped,
        conflicts: plan.conflicts.length,
        received: parsed.total,
      };
      const completed = await tx.calendarConnection.updateMany({
        where: { id: connectionId, syncLeaseToken: leaseToken },
        data: {
          lastSuccessAt: now,
          lastError: null,
          errorCount: 0,
          lastResult: result,
          syncLeaseToken: null,
          syncLeaseUntil: null,
        },
      });
      if (completed.count !== 1) {
        const error = new Error('تم تجاوز نتيجة مزامنة أقدم؛ لم تتغير أي تواريخ');
        error.code = 'SYNC_LOST';
        throw error;
      }
    }, {
      // Prisma defaults interactive transactions to 5 seconds. A feed with
      // many events/conflicts can exceed that on remote Postgres, after
      // which Prisma rejects later queries with "Transaction not found".
      timeout: 30000,
      maxWait: 10000,
    });
    const txMs = Date.now() - txStart;

    console.log(JSON.stringify({
      event: 'calendar-sync-connection',
      connectionId,
      platform: connection.platform,
      apartmentId: connection.apartmentId,
      httpStatus: metrics.httpStatus ?? null,
      etag: metrics.etag ?? null,
      lastModified: metrics.lastModified ?? null,
      payloadBytes: metrics.payloadBytes ?? 0,
      downloadMs, parseMs, planMs, txMs,
      eventsIn: parsed.total,
      eventsOut: parsed.events.length,
      upserts: plan.upserts.length,
      missing: plan.missing.length,
      conflicts: plan.conflicts.length,
      counts: plan.counts,
    }));

    for (const conflict of newConflictNotifications) {
      try {
        await notify({
          userIds: [connection.userId],
          title: 'تعارض في مزامنة التقويم',
          message: `${connection.apartment.name}: ${conflict.message}`,
          type: 'warning',
          link: 'settings',
          source: 'calendar',
          tag: `calendar-conflict:${conflict.id}`,
          urgent: true,
          // The only calendar notification that opts into web push: a new double-
          // booking conflict is urgent enough to reach the device, not just the bell.
          push: true,
        });
      } catch (notificationError) {
        console.error('Calendar conflict notification failed:', notificationError);
      }
    }

    return {
      ok: true,
      connectionId,
      apartmentId: connection.apartmentId,
      result: {
        ...plan.counts,
        skipped: plan.skipped,
        conflicts: plan.conflicts.length,
        received: parsed.total,
      },
    };
  } catch (error) {
    const message = errorMessage(error);
    const released = await prisma.calendarConnection.updateMany({
      where: { id: connectionId, syncLeaseToken: leaseToken },
      data: {
        lastError: message,
        errorCount: { increment: 1 },
        syncLeaseToken: null,
        syncLeaseUntil: null,
      },
    });
    if (released.count !== 1 || error.code === 'SYNC_LOST') {
      return { ok: false, code: 'SYNC_LOST', connectionId, error: 'تم تجاوز نتيجة مزامنة أقدم؛ لم تتغير أي تواريخ' };
    }
    const state = await prisma.calendarConnection.findUnique({
      where: { id: connectionId },
      select: { errorCount: true },
    });
    if (state?.errorCount === 3) {
      try {
        await notify({
          userIds: [connection.userId],
          title: 'مزامنة التقويم متوقفة مؤقتاً',
          message: `تعذر تحديث ${connection.platform} للوحدة ${connection.apartment.name} ثلاث مرات متتالية. التواريخ الحالية محفوظة ولم تُفتح تلقائياً. الخطأ: ${message}`,
          type: 'warning',
          link: 'settings',
          source: 'calendar',
          tag: `calendar-sync-error:${connection.id}`,
          urgent: true,
        });
      } catch (notificationError) {
        console.error('Calendar sync error notification failed:', notificationError);
      }
    }
    return { ok: false, connectionId, error: message };
  }
}

export async function syncAllCalendarConnections(options = {}) {
  const allStart = Date.now();
  const connections = await prisma.calendarConnection.findMany({
    where: { enabled: true },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
  });
  const results = [];
  for (const connection of connections) {
    // Sequential requests avoid bursting every platform at once.
    results.push(await syncCalendarConnection(connection.id, options));
  }
  console.log(JSON.stringify({
    event: 'calendar-sync-all',
    connections: results.length,
    succeeded: results.filter((r) => r.ok).length,
    totalMs: Date.now() - allStart,
  }));
  return {
    total: results.length,
    succeeded: results.filter((result) => result.ok).length,
    failed: results.filter((result) => !result.ok).length,
    results,
  };
}

export async function buildApartmentICalendar(apartmentId, { now = new Date() } = {}) {
  const apartment = await prisma.apartment.findUnique({
    where: { id: apartmentId },
    select: { id: true, name: true },
  });
  if (!apartment) return null;

  const historyStart = new Date(now.getTime() - 400 * 86400000);
  const [bookings, externalEvents, manualBlocks] = await Promise.all([
    prisma.booking.findMany({
      where: {
        apartmentId,
        status: { notIn: NON_BLOCKING_BOOKING_STATUSES },
        endDate: { gte: historyStart },
      },
      select: { id: true, startDate: true, endDate: true },
    }),
    // Events linked to a booking are excluded: the booking itself already
    // exports those dates, and exporting both would duplicate the stay.
    prisma.calendarEvent.findMany({
      where: { apartmentId, status: 'active', matchedBookingId: null, endDate: { gte: historyStart } },
      include: { connection: { select: { platform: true } } },
    }),
    prisma.availabilityBlock.findMany({
      where: { apartmentId, endDate: { gte: historyStart } },
      select: { id: true, startDate: true, endDate: true },
    }),
  ]);

  const events = [
    ...bookings.map((booking) => ({
      uid: `${OWN_CALENDAR_UID_PREFIX}booking-${booking.id}`,
      startDate: booking.startDate,
      endDate: booking.endDate,
      summary: 'Reserved - Rent Flow',
    })),
    ...externalEvents.map((event) => ({
      uid: `${OWN_CALENDAR_UID_PREFIX}external-${event.id}`,
      startDate: event.startDate,
      endDate: event.endDate,
      summary: `Reserved - ${event.connection.platform}`,
    })),
    // Manual blocks export as plain busy dates — no reason, no guest data.
    ...manualBlocks.map((block) => ({
      uid: `${OWN_CALENDAR_UID_PREFIX}block-${block.id}`,
      startDate: block.startDate,
      endDate: block.endDate,
      summary: 'Reserved - Rent Flow',
    })),
  ].sort((a, b) => new Date(a.startDate) - new Date(b.startDate));

  return {
    apartment,
    calendar: buildICalendar({ calendarName: `${apartment.name} - Rent Flow`, events, now }),
    eventCount: events.length,
  };
}
