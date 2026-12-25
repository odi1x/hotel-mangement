import test from 'node:test';
import assert from 'node:assert/strict';
import { syncCalendarConnection } from '../server/calendar/calendar-sync.js';

// ---------------------------------------------------------------------------
// In-memory fake Prisma. NEVER touches the real database — it exists only so
// syncCalendarConnection can be exercised end-to-end (lease, download, plan,
// transaction, conflict resolution) against deterministic fixtures.
// ---------------------------------------------------------------------------

const coerce = (value) => (value instanceof Date ? value.getTime() : value);

function matchesWhere(record, where = {}) {
  for (const [key, cond] of Object.entries(where)) {
    if (key === 'OR') { if (!cond.some((c) => matchesWhere(record, c))) return false; continue; }
    if (key === 'AND') { if (!cond.every((c) => matchesWhere(record, c))) return false; continue; }
    if (key === 'NOT') { if (matchesWhere(record, cond)) return false; continue; }
    const value = record[key];
    const isOperator = cond !== null && typeof cond === 'object' && !Array.isArray(cond) && !(cond instanceof Date);
    if (isOperator) {
      for (const [op, operand] of Object.entries(cond)) {
        const a = coerce(value);
        const b = coerce(operand);
        if (op === 'equals') { if (a !== b) return false; }
        else if (op === 'not') { if (a === b) return false; }
        else if (op === 'in') { if (!operand.map(coerce).includes(a)) return false; }
        else if (op === 'notIn') { if (operand.map(coerce).includes(a)) return false; }
        else if (op === 'lt') { if (!(a < b)) return false; }
        else if (op === 'lte') { if (!(a <= b)) return false; }
        else if (op === 'gt') { if (!(a > b)) return false; }
        else if (op === 'gte') { if (!(a >= b)) return false; }
        else if (op === 'contains') { if (!String(a ?? '').includes(String(b ?? ''))) return false; }
        else return false;
      }
    } else if (coerce(value) !== coerce(cond)) return false;
  }
  return true;
}

function applyData(record, data) {
  for (const [key, val] of Object.entries(data)) {
    const isOperator = val !== null && typeof val === 'object' && !Array.isArray(val) && !(val instanceof Date)
      && ('increment' in val || 'decrement' in val || 'set' in val || 'multiply' in val);
    if (isOperator) {
      if ('increment' in val) record[key] = (record[key] || 0) + val.increment;
      else if ('decrement' in val) record[key] = (record[key] || 0) - val.decrement;
      else if ('multiply' in val) record[key] = (record[key] || 0) * val.multiply;
      else record[key] = val.set;
    } else {
      record[key] = val;
    }
  }
}

function pick(record, select) {
  const out = {};
  for (const key of Object.keys(select)) out[key] = record[key];
  return out;
}

function shape(record, opts, store) {
  const { select, include } = opts || {};
  const out = select ? pick(record, select) : { ...record };
  if (include) {
    for (const rel of Object.keys(include)) {
      const relSpec = include[rel] || {};
      let related = null;
      if (rel === 'apartment') related = store.apartment.find((a) => a.id === record.apartmentId) || null;
      else if (rel === 'connection') related = store.calendarConnection.find((c) => c.id === record.connectionId) || null;
      if (related && relSpec.select) related = pick(related, relSpec.select);
      out[rel] = related;
    }
  }
  return out;
}

function createFakePrisma(initial = {}) {
  const store = {
    calendarConnection: [], calendarEvent: [], booking: [], availabilityBlock: [],
    calendarConflict: [], apartment: [], user: [], notification: [],
    ...initial,
  };
  let seq = 1;
  const nextId = (name) => `${name}-${seq++}`;

  const makeModel = (name) => ({
    findUnique: async ({ where = {}, select, include }) => {
      const rec = store[name].find((r) => matchesWhere(r, where));
      return rec ? shape(rec, { select, include }, store) : null;
    },
    findFirst: async ({ where = {}, select, include }) => {
      const rec = store[name].find((r) => matchesWhere(r, where));
      return rec ? shape(rec, { select, include }, store) : null;
    },
    findMany: async ({ where = {}, select, include, orderBy, skip, take }) => {
      let rows = store[name].filter((r) => matchesWhere(r, where));
      if (orderBy) {
        const [field] = Object.keys(orderBy);
        const dir = orderBy[field] === 'desc' ? -1 : 1;
        rows = [...rows].sort((x, y) => {
          const a = coerce(x[field]); const b = coerce(y[field]);
          return (a > b ? 1 : a < b ? -1 : 0) * dir;
        });
      }
      if (skip) rows = rows.slice(skip);
      if (take != null) rows = rows.slice(0, take);
      return rows.map((r) => shape(r, { select, include }, store));
    },
    count: async ({ where = {} }) => store[name].filter((r) => matchesWhere(r, where)).length,
    updateMany: async ({ where = {}, data }) => {
      const targets = store[name].filter((r) => matchesWhere(r, where));
      for (const rec of targets) applyData(rec, data);
      return { count: targets.length };
    },
    update: async ({ where = {}, data }) => {
      const rec = store[name].find((r) => matchesWhere(r, where));
      if (!rec) throw new Error(`fake ${name}.update: nothing matches ${JSON.stringify(where)}`);
      applyData(rec, data);
      return { ...rec };
    },
    create: async ({ data }) => {
      const rec = { id: nextId(name), ...data };
      if (name === 'calendarConflict' && rec.status == null) rec.status = 'open';
      store[name].push(rec);
      return { ...rec };
    },
    upsert: async ({ where = {}, create, update }) => {
      let existing;
      if (where.connectionId_externalUid) {
        const { connectionId, externalUid } = where.connectionId_externalUid;
        existing = store.calendarEvent.find((e) => e.connectionId === connectionId && e.externalUid === externalUid) || null;
      } else {
        existing = store[name].find((r) => matchesWhere(r, where)) || null;
      }
      if (existing) { applyData(existing, update); return { ...existing }; }
      const rec = { id: nextId(name), ...create };
      if (name === 'calendarConflict' && rec.status == null) rec.status = 'open';
      store[name].push(rec);
      return { ...rec };
    },
  });

  const fake = {
    calendarConnection: makeModel('calendarConnection'),
    calendarEvent: makeModel('calendarEvent'),
    booking: makeModel('booking'),
    availabilityBlock: makeModel('availabilityBlock'),
    calendarConflict: makeModel('calendarConflict'),
    apartment: makeModel('apartment'),
    user: makeModel('user'),
    notification: makeModel('notification'),
  };
  // Interactive transactions in Prisma hand the callback a transaction client.
  // For the fake we hand back the same store — enough to test the logic, and
  // none of these tests exercise rollback.
  fake.$transaction = async (fn) => fn(fake);
  return { fake, store };
}

// ---------------------------------------------------------------------------
// Fixtures + helpers
// ---------------------------------------------------------------------------

const NOW = new Date('2026-12-01T00:00:00.000Z');
const PUBLIC_IP = [{ address: '93.184.216.34', family: 4 }];

function connectionRow(overrides = {}) {
  return {
    id: 'conn1', userId: 'user1', apartmentId: 'apt1', platform: 'Airbnb',
    importUrl: 'https://example.com/feed.ics', importUrlHash: 'hash', enabled: true,
    lastSyncAt: null, syncLeaseToken: null, syncLeaseUntil: null, lastSuccessAt: null,
    lastError: null, errorCount: 0, lastResult: {},
    ...overrides,
  };
}

function makeFeed(events) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//RentFlow//Test//EN'];
  for (const e of events) {
    lines.push('BEGIN:VEVENT', `UID:${e.uid}`, `DTSTART;VALUE=DATE:${e.start}`, `DTEND;VALUE=DATE:${e.end}`, 'SUMMARY:Reserved - Test');
    if (e.status === 'cancelled') lines.push('STATUS:CANCELLED');
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

const noopNotify = async () => ({ created: 0, pushed: 0, skipped: 0, recipients: 0 });

// ---------------------------------------------------------------------------
// (a) Two-strike cancellation must survive an unchanged feed.
// ---------------------------------------------------------------------------
test('(a) cancels an event only after two consecutive syncs without it', async () => {
  const { fake, store } = createFakePrisma({
    calendarConnection: [connectionRow()],
    apartment: [{ id: 'apt1', name: 'Apt 1', userId: 'user1' }],
  });

  let feedText = makeFeed([
    { uid: 'airbnb-A', start: '20261210', end: '20261215' },
    { uid: 'airbnb-B', start: '20261220', end: '20261225' },
  ]);
  const fetchImpl = async () => new Response(feedText, { status: 200 });
  const opts = { prisma: fake, notify: noopNotify, fetchImpl, lookupImpl: async () => PUBLIC_IP, now: NOW };

  // Sync 1: A + B present → both created.
  const first = await syncCalendarConnection('conn1', opts);
  assert.equal(first.ok, true);
  assert.equal(store.calendarEvent.length, 2);

  // Sync 2: guest cancelled A → feed now has B only → A missing once.
  feedText = makeFeed([{ uid: 'airbnb-B', start: '20261220', end: '20261225' }]);
  await syncCalendarConnection('conn1', opts);
  const aAfterOne = store.calendarEvent.find((e) => e.externalUid === 'airbnb-A');
  assert.equal(aAfterOne.status, 'active', 'A stays active after a single missing snapshot');
  assert.equal(aAfterOne.missingCount, 1);

  // Sync 3: identical B-only feed → A missing a second time → cancelled.
  await syncCalendarConnection('conn1', opts);
  const aAfterTwo = store.calendarEvent.find((e) => e.externalUid === 'airbnb-A');
  assert.equal(aAfterTwo.status, 'cancelled', 'A must be cancelled after two consecutive missing syncs');
  assert.equal(aAfterTwo.missingCount, 2);
});

// ---------------------------------------------------------------------------
// (b) Conflict resolution must survive an unchanged feed.
// ---------------------------------------------------------------------------
test('(b) resolves a conflict once the clashing booking is cancelled', async () => {
  const { fake, store } = createFakePrisma({
    calendarConnection: [connectionRow()],
    apartment: [{ id: 'apt1', name: 'Apt 1', userId: 'user1' }],
    booking: [{
      id: 'bk1', apartmentId: 'apt1', source: 'manual', residentName: 'Guest',
      startDate: new Date('2026-12-12T12:00:00.000Z'), endDate: new Date('2026-12-20T12:00:00.000Z'),
      status: 'active',
    }],
  });

  // Event A (Dec 10-15) overlaps the manual booking bk1 (Dec 12-20).
  const feedText = makeFeed([{ uid: 'airbnb-A', start: '20261210', end: '20261215' }]);
  const fetchImpl = async () => new Response(feedText, { status: 200 });
  const opts = { prisma: fake, notify: noopNotify, fetchImpl, lookupImpl: async () => PUBLIC_IP, now: NOW };

  // Sync 1: conflict opens against the active booking.
  await syncCalendarConnection('conn1', opts);
  assert.equal(store.calendarConflict.length, 1, 'a conflict should open against the manual booking');
  assert.equal(store.calendarConflict[0].status, 'open');
  assert.equal(store.calendarConflict[0].blockerId, 'bk1');

  // Operator cancels the manual booking.
  store.booking[0].status = 'cancelled';

  // Sync 2: same feed, but bk1 is no longer a blocker → the conflict must resolve.
  await syncCalendarConnection('conn1', opts);
  assert.equal(store.calendarConflict[0].status, 'resolved', 'conflict must resolve once the booking is cancelled');
});

// ---------------------------------------------------------------------------
// (c) A failed download is a no-op that still releases the lease.
// ---------------------------------------------------------------------------
test('(c) a failed download changes no events and releases the lease', async () => {
  const { fake, store } = createFakePrisma({
    calendarConnection: [connectionRow()],
    apartment: [{ id: 'apt1', name: 'Apt 1', userId: 'user1' }],
    calendarEvent: [{
      id: 'evtA', userId: 'user1', apartmentId: 'apt1', connectionId: 'conn1', externalUid: 'airbnb-A',
      summary: 'Reserved - Test', description: null,
      startDate: new Date('2026-12-10T12:00:00.000Z'), endDate: new Date('2026-12-15T12:00:00.000Z'),
      status: 'active', missingCount: 0, lastSeenAt: NOW, matchedBookingId: null,
    }],
  });

  const fetchImpl = async () => { throw new Error('network down'); };
  const result = await syncCalendarConnection('conn1', {
    prisma: fake, notify: noopNotify, fetchImpl, lookupImpl: async () => PUBLIC_IP, now: NOW,
  });

  assert.equal(result.ok, false, 'a failed download must not report success');
  const a = store.calendarEvent.find((e) => e.externalUid === 'airbnb-A');
  assert.equal(a.status, 'active', 'a failed sync must never cancel or open dates');
  assert.equal(a.missingCount, 0);
  const conn = store.calendarConnection[0];
  assert.equal(conn.syncLeaseToken, null, 'lease token must be released');
  assert.equal(conn.syncLeaseUntil, null, 'lease expiry must be released');
  assert.equal(conn.errorCount, 1, 'error count increments once');
});

// ---------------------------------------------------------------------------
// (d) A new conflict requests a push once; re-syncing the same conflict does not.
// ---------------------------------------------------------------------------
test('(d) a new conflict pushes once and a repeat sync does not push again', async () => {
  const { fake, store } = createFakePrisma({
    calendarConnection: [connectionRow()],
    apartment: [{ id: 'apt1', name: 'Apt 1', userId: 'user1' }],
    booking: [{
      id: 'bk1', apartmentId: 'apt1', source: 'manual', residentName: 'Guest',
      startDate: new Date('2026-12-12T12:00:00.000Z'), endDate: new Date('2026-12-20T12:00:00.000Z'),
      status: 'active',
    }],
  });

  const notifyCalls = [];
  const notifyStub = async (payload) => {
    notifyCalls.push(payload);
    return { created: 1, pushed: payload.push === true ? 1 : 0, skipped: 0, recipients: 1 };
  };

  const feedText = makeFeed([{ uid: 'airbnb-A', start: '20261210', end: '20261215' }]);
  const fetchImpl = async () => new Response(feedText, { status: 200 });
  const opts = { prisma: fake, notify: notifyStub, fetchImpl, lookupImpl: async () => PUBLIC_IP, now: NOW };

  // Sync 1: the conflict is new → exactly one push request for it.
  await syncCalendarConnection('conn1', opts);
  assert.equal(store.calendarConflict.length, 1, 'a conflict opens against the manual booking');
  assert.equal(notifyCalls.filter((c) => c.push === true).length, 1, 'a new conflict requests a push once');

  // Sync 2: identical feed, conflict still open → no second push request.
  await syncCalendarConnection('conn1', opts);
  assert.equal(store.calendarConflict.length, 1, 'the conflict is not duplicated');
  assert.equal(notifyCalls.filter((c) => c.push === true).length, 1, 're-syncing the same conflict does not push again');
});