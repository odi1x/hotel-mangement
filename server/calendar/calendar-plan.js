import { rangesOverlap } from './ical.js';

export const OWN_CALENDAR_UID_PREFIX = 'rentflow-';

const time = (date) => new Date(date).getTime();
const sameText = (a, b) => (a || null) === (b || null);

function contentChanged(existing, data) {
  if (!existing) return true;
  return time(existing.startDate) !== time(data.startDate)
    || time(existing.endDate) !== time(data.endDate)
    || existing.status !== data.status
    || !sameText(existing.summary, data.summary)
    || !sameText(existing.description, data.description);
}

/**
 * Pure reconciliation step, kept separate from Prisma so the safety rules
 * are directly testable. The caller supplies bookings and events from OTHER
 * connections as blockers. Nothing in here opens a date after a feed error:
 * this planner only runs after a complete, successful calendar download.
 */
export function planCalendarSync({
  incoming,
  existingEvents,
  externalBlockers,
  now = new Date(),
  initialSkipped = 0,
}) {
  const existingByUid = new Map((existingEvents || []).map((event) => [event.externalUid, event]));
  const incomingByUid = new Map();
  let skipped = initialSkipped;

  for (const event of incoming || []) {
    if (!event?.uid || event.uid.startsWith(OWN_CALENDAR_UID_PREFIX)) { skipped++; continue; }
    if (incomingByUid.has(event.uid)) { skipped++; continue; }
    incomingByUid.set(event.uid, event);
  }

  const upserts = [];
  const counts = { created: 0, updated: 0, cancelled: 0, unchanged: 0 };

  for (const [uid, incomingEvent] of incomingByUid) {
    const existing = existingByUid.get(uid);
    const startDate = incomingEvent.startDate || existing?.startDate;
    const endDate = incomingEvent.endDate || existing?.endDate;
    if (!startDate || !endDate) { skipped++; continue; }

    const data = {
      externalUid: uid,
      summary: incomingEvent.summary ?? existing?.summary ?? null,
      description: incomingEvent.description ?? existing?.description ?? null,
      startDate,
      endDate,
      status: incomingEvent.status === 'cancelled' ? 'cancelled' : 'active',
      missingCount: 0,
      lastSeenAt: now,
    };

    let change = 'unchanged';
    if (!existing) {
      change = data.status === 'cancelled' ? 'unchanged' : 'created';
      if (change === 'created') counts.created++;
    } else if (contentChanged(existing, data)) {
      if (data.status === 'cancelled' && existing.status !== 'cancelled') {
        change = 'cancelled';
        counts.cancelled++;
      } else {
        change = 'updated';
        counts.updated++;
      }
    } else {
      counts.unchanged++;
    }

    upserts.push({ uid, existingId: existing?.id || null, data, change });
  }

  const missing = [];
  for (const existing of existingEvents || []) {
    if (incomingByUid.has(existing.externalUid) || existing.status !== 'active') continue;
    const missingCount = (existing.missingCount || 0) + 1;
    const shouldCancel = missingCount >= 2;
    if (shouldCancel) counts.cancelled++;
    missing.push({
      uid: existing.externalUid,
      existingId: existing.id,
      data: { missingCount, status: shouldCancel ? 'cancelled' : 'active' },
      change: shouldCancel ? 'cancelled' : 'unchanged',
    });
  }

  // Final active state inside this connection, including events that are
  // allowed to survive their first missing snapshot.
  const sameConnectionActive = [];
  for (const operation of upserts) {
    if (operation.data.status === 'active') {
      sameConnectionActive.push({ ...operation.data, uid: operation.uid });
    }
  }
  for (const operation of missing) {
    if (operation.data.status !== 'active') continue;
    const existing = existingByUid.get(operation.uid);
    if (existing) sameConnectionActive.push({ ...existing, ...operation.data, uid: operation.uid });
  }

  const blockers = (externalBlockers || []).filter((item) => item?.id && item.startDate && item.endDate);
  const conflicts = [];
  const conflictKeys = new Set();
  for (const operation of upserts) {
    const event = operation.data;
    if (event.status !== 'active') continue;
    const ownAndExternal = [
      ...blockers,
      ...sameConnectionActive
        .filter((other) => other.uid !== operation.uid)
        .map((other) => ({
          id: `uid:${other.uid}`,
          kind: 'event',
          label: other.summary || 'حدث خارجي',
          startDate: other.startDate,
          endDate: other.endDate,
        })),
    ];

    for (const blocker of ownAndExternal) {
      if (!rangesOverlap(event.startDate, event.endDate, blocker.startDate, blocker.endDate)) continue;
      const blockerType = blocker.kind === 'booking' ? 'booking'
        : blocker.kind === 'block' ? 'block'
        : 'event';
      const key = `${operation.uid}|${blockerType}|${blocker.id}`;
      if (conflictKeys.has(key)) continue;
      conflictKeys.add(key);
      conflicts.push({
        uid: operation.uid,
        blockerType,
        blockerId: String(blocker.id),
        blockerLabel: blocker.label || null,
        startDate: new Date(Math.max(time(event.startDate), time(blocker.startDate))),
        endDate: new Date(Math.min(time(event.endDate), time(blocker.endDate))),
      });
    }
  }

  return { upserts, missing, conflicts, counts, skipped };
}
