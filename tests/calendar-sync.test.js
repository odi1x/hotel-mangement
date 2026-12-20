import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { assertPublicCalendarUrl, buildICalendar, parseICalendar } from '../server/calendar/ical.js';
import { planCalendarSync } from '../server/calendar/calendar-plan.js';
import { downloadCalendar } from '../server/calendar/calendar-sync.js';
import { calendarEventToStay, extractReservationUrl, mergeCalendarStays } from '../src/lib/calendarEvents.js';

const day = (value) => new Date(`${value}T12:00:00.000Z`);
const imported = (uid, start, end, extra = {}) => ({
  uid,
  startDate: day(start),
  endDate: day(end),
  status: 'active',
  summary: 'Reserved',
  description: null,
  ...extra,
});
const stored = (uid, start, end, extra = {}) => ({
  id: `db-${uid}`,
  externalUid: uid,
  startDate: day(start),
  endDate: day(end),
  status: 'active',
  summary: 'Reserved',
  description: null,
  missingCount: 0,
  ...extra,
});

test('parses all-day events, folded text, and UID-only cancellations', () => {
  const feed = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:airbnb-123',
    'DTSTART;VALUE=DATE:20261210',
    'DTEND;VALUE=DATE:20261215',
    'SUMMARY:Reserved',
    'DESCRIPTION:First line\\nSecond\\, folded',
    ' continuation',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:airbnb-cancelled',
    'STATUS:CANCELLED',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:transparent',
    'DTSTART;VALUE=DATE:20261220',
    'TRANSP:TRANSPARENT',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  const parsed = parseICalendar(feed);
  assert.equal(parsed.events.length, 2);
  assert.equal(parsed.skipped, 1);
  assert.equal(parsed.events[0].uid, 'airbnb-123');
  assert.equal(parsed.events[0].startDate.toISOString(), '2026-12-10T12:00:00.000Z');
  assert.equal(parsed.events[0].endDate.toISOString(), '2026-12-15T12:00:00.000Z');
  assert.match(parsed.events[0].description, /Second, foldedcontinuation/);
  assert.equal(parsed.events[1].status, 'cancelled');
  assert.equal(parsed.events[1].startDate, null);
});

test('rejects non-calendar responses', () => {
  assert.throws(() => parseICalendar('<html>not a calendar</html>'), /iCal/);
});

test('export uses exclusive checkout dates and omits cancelled/private data', () => {
  const calendar = buildICalendar({
    calendarName: 'Apartment 101',
    now: day('2026-12-01'),
    events: [
      { uid: 'rentflow-booking-1', startDate: day('2026-12-10'), endDate: day('2026-12-15'), summary: 'Reserved - Rent Flow' },
      { uid: 'rentflow-booking-2', startDate: day('2026-12-20'), endDate: day('2026-12-22'), summary: 'Cancelled', status: 'cancelled' },
    ],
  });
  assert.match(calendar, /DTSTART;VALUE=DATE:20261210/);
  assert.match(calendar, /DTEND;VALUE=DATE:20261215/);
  assert.match(calendar, /REFRESH-INTERVAL;VALUE=DURATION:PT15M/);
  assert.doesNotMatch(calendar, /rentflow-booking-2/);
  assert.doesNotMatch(calendar, /guest@example.com|\+9665/);
});

test('creates once and remains idempotent on an unchanged snapshot', () => {
  const incoming = imported('airbnb-1', '2026-12-10', '2026-12-15');
  const first = planCalendarSync({ incoming: [incoming], existingEvents: [], externalBlockers: [] });
  assert.equal(first.counts.created, 1);

  const existing = { id: 'db-1', ...first.upserts[0].data };
  const second = planCalendarSync({ incoming: [incoming], existingEvents: [existing], externalBlockers: [] });
  assert.equal(second.counts.created, 0);
  assert.equal(second.counts.updated, 0);
  assert.equal(second.counts.unchanged, 1);
});

test('updates a changed reservation and cancels after two missing snapshots', () => {
  const original = stored('airbnb-1', '2026-12-10', '2026-12-15');
  const changed = planCalendarSync({
    incoming: [imported('airbnb-1', '2026-12-11', '2026-12-16')],
    existingEvents: [original],
    externalBlockers: [],
  });
  assert.equal(changed.counts.updated, 1);

  const firstMissing = planCalendarSync({ incoming: [], existingEvents: [original], externalBlockers: [] });
  assert.equal(firstMissing.missing[0].data.missingCount, 1);
  assert.equal(firstMissing.missing[0].data.status, 'active');
  assert.equal(firstMissing.counts.cancelled, 0);

  const secondMissing = planCalendarSync({
    incoming: [],
    existingEvents: [{ ...original, missingCount: 1 }],
    externalBlockers: [],
  });
  assert.equal(secondMissing.missing[0].data.status, 'cancelled');
  assert.equal(secondMissing.counts.cancelled, 1);
});

test('a platform blackout with no booking opens after two missing snapshots', () => {
  // The platform closes dates without a booking (host blackout / maintenance)
  // and later releases them by removing the event from the feed. One absence
  // is not proof of a release — the dates stay closed — and the second
  // consecutive absence cancels the event, which opens the dates everywhere:
  // grids, public link, and export all filter on status 'active'.
  const blackout = stored('blackout-1', '2026-12-10', '2026-12-15');

  const first = planCalendarSync({ incoming: [], existingEvents: [blackout], externalBlockers: [] });
  assert.equal(first.missing[0].data.missingCount, 1);
  assert.equal(first.missing[0].data.status, 'active');
  assert.equal(first.counts.cancelled, 0);

  const second = planCalendarSync({
    incoming: [],
    existingEvents: [{ ...blackout, missingCount: 1 }],
    externalBlockers: [],
  });
  assert.equal(second.missing[0].data.status, 'cancelled');
  assert.equal(second.counts.cancelled, 1);

  // The released event no longer occupies the availability grids.
  const merged = mergeCalendarStays([], [{ ...blackout, status: 'cancelled' }], []);
  assert.equal(merged.length, 0);
});

test('UID-only cancellation reuses stored dates', () => {
  const original = stored('airbnb-1', '2026-12-10', '2026-12-15');
  const plan = planCalendarSync({
    incoming: [{ uid: 'airbnb-1', status: 'cancelled', startDate: null, endDate: null }],
    existingEvents: [original],
    externalBlockers: [],
  });
  assert.equal(plan.upserts[0].data.status, 'cancelled');
  assert.equal(plan.upserts[0].data.startDate.toISOString(), original.startDate.toISOString());
  assert.equal(plan.counts.cancelled, 1);
});

test('flags real overlaps but permits noon checkout/check-in', () => {
  const blocker = { id: 'booking-1', kind: 'booking', label: 'Manual', startDate: day('2026-12-12'), endDate: day('2026-12-20') };
  const overlap = planCalendarSync({
    incoming: [imported('airbnb-1', '2026-12-10', '2026-12-15')],
    existingEvents: [],
    externalBlockers: [blocker],
  });
  assert.equal(overlap.conflicts.length, 1);
  assert.equal(overlap.conflicts[0].blockerId, 'booking-1');

  const backToBack = planCalendarSync({
    incoming: [imported('airbnb-2', '2026-12-05', '2026-12-12')],
    existingEvents: [],
    externalBlockers: [blocker],
  });
  assert.equal(backToBack.conflicts.length, 0);
});

test('ignores Rent Flow events returning through another feed', () => {
  const plan = planCalendarSync({
    incoming: [imported('rentflow-booking-1', '2026-12-10', '2026-12-15')],
    existingEvents: [],
    externalBlockers: [],
  });
  assert.equal(plan.upserts.length, 0);
  assert.equal(plan.skipped, 1);
});

test('honours DURATION when DTEND is absent', () => {
  const feed = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'UID:duration-1',
    'DTSTART;VALUE=DATE:20261210',
    'DURATION:P3D',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const parsed = parseICalendar(feed);
  assert.equal(parsed.events[0].endDate.toISOString(), '2026-12-13T12:00:00.000Z');
});

test('rejects recurring or malformed snapshots instead of opening dates', () => {
  const recurring = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'UID:recurring-1',
    'DTSTART;VALUE=DATE:20261210',
    'RRULE:FREQ=DAILY',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  assert.throws(() => parseICalendar(recurring), /RRULE/);

  const malformed = recurring.replace('RRULE:FREQ=DAILY', 'DTSTART:BAD-DATE');
  assert.throws(() => parseICalendar(malformed), /تاريخ بداية غير صالح/);

  const impossible = recurring.replace('DTSTART;VALUE=DATE:20261210', 'DTSTART;VALUE=DATE:20260230').replace('RRULE:FREQ=DAILY', 'DTEND;VALUE=DATE:20260302');
  assert.throws(() => parseICalendar(impossible), /تاريخ بداية غير صالح/);

  const reversed = recurring.replace('RRULE:FREQ=DAILY', 'DTEND;VALUE=DATE:20261201');
  assert.throws(() => parseICalendar(reversed), /نطاق تاريخ غير صالح/);
});

test('blocks private calendar URLs including bracketed IPv6', () => {
  assert.throws(() => assertPublicCalendarUrl('http://127.0.0.1/calendar.ics'), /خدمة عامة/);
  assert.throws(() => assertPublicCalendarUrl('http://[::1]/calendar.ics'), /خدمة عامة/);
  assert.throws(() => assertPublicCalendarUrl('http://[fd00::1]/calendar.ics'), /خدمة عامة/);
  assert.throws(() => assertPublicCalendarUrl('http://[::ffff:127.0.0.1]/calendar.ics'), /خدمة عامة/);
  assert.throws(() => assertPublicCalendarUrl('http://[::ffff:7f00:1]/calendar.ics'), /خدمة عامة/);
  assert.throws(() => assertPublicCalendarUrl('http://[::ffff:a9fe:a9fe]/latest'), /خدمة عامة/);
  assert.throws(() => assertPublicCalendarUrl('http://169.254.169.254/latest'), /خدمة عامة/);
  assert.equal(assertPublicCalendarUrl('https://example.com/calendar.ics').hostname, 'example.com');
});

test('enforces the byte limit while streaming a chunked response', async () => {
  let pulls = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (pulls >= 4) return controller.close();
      pulls++;
      controller.enqueue(new Uint8Array(1024));
      return undefined;
    },
  });
  const fetchImpl = async () => new Response(stream, { status: 200 });
  await assert.rejects(
    downloadCalendar('https://example.com/feed.ics', { fetchImpl, allowLocal: true, maxBytes: 1024 }),
    /أكبر من الحد المسموح/
  );
});

test('timeout covers a response body that never finishes', async () => {
  const fetchImpl = async (_url, { signal }) => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('BEGIN:VCALENDAR\r\n'));
        signal.addEventListener('abort', () => controller.error(new Error('aborted by test')));
      },
    });
    return new Response(stream, { status: 200 });
  };
  await assert.rejects(
    downloadCalendar('https://example.com/feed.ics', { fetchImpl, allowLocal: true, timeoutMs: 20 })
  );
});

test('downloads a normal bounded calendar response', async () => {
  const text = 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n';
  const fetchImpl = async () => new Response(text, { status: 200 });
  const downloaded = await downloadCalendar('https://example.com/feed.ics', { fetchImpl, allowLocal: true });
  assert.equal(downloaded, text);
});

test('extracts reservation links from event text and rejects unsafe protocols', () => {
  assert.equal(
    extractReservationUrl('Reserved. See https://www.airbnb.com/trips/123. for details'),
    'https://www.airbnb.com/trips/123'
  );
  assert.equal(extractReservationUrl(null, 'https://booking.example/x'), 'https://booking.example/x');
  assert.equal(extractReservationUrl('javascript:alert(1) https://ok.example/a'), 'https://ok.example/a');
  assert.equal(extractReservationUrl('no links here'), '');
  assert.equal(extractReservationUrl(undefined, ''), '');
});

test('external stays carry the reservation URL and matched-booking state', () => {
  const stay = calendarEventToStay({
    id: 'ev1',
    apartmentId: 'apt1',
    connectionId: 'conn1',
    platform: 'Airbnb',
    summary: 'Reserved',
    description: 'Booking ref https://example.com/r/1',
    startDate: day('2026-12-10'),
    endDate: day('2026-12-15'),
    status: 'active',
    matchedBookingId: 'bk1',
  });
  assert.equal(stay.reservationUrl, 'https://example.com/r/1');
  assert.equal(stay.matchedBookingId, 'bk1');
  assert.equal(stay.isCalendarExternal, true);
});

test('merging skips matched events and includes manual blocks', () => {
  const booking = { id: 'bk1', apartmentId: 'apt1', startDate: day('2026-12-10'), endDate: day('2026-12-15') };
  const matched = { id: 'ev1', apartmentId: 'apt1', status: 'active', matchedBookingId: 'bk1', startDate: day('2026-12-10'), endDate: day('2026-12-15') };
  const unmatched = { id: 'ev2', apartmentId: 'apt1', status: 'active', startDate: day('2026-12-20'), endDate: day('2026-12-22') };
  const block = { id: 'bl1', apartmentId: 'apt1', startDate: day('2026-12-25'), endDate: day('2026-12-28'), reason: 'صيانة' };

  const merged = mergeCalendarStays([booking], [matched, unmatched], [block]);
  assert.equal(merged.length, 3);
  assert.ok(merged.some((stay) => stay.id === 'block-bl1' && stay.isAvailabilityBlock));
  assert.ok(!merged.some((stay) => stay.id === 'calendar-ev1'));
  assert.ok(merged.some((stay) => stay.id === 'calendar-ev2'));

  // Backwards-compatible: blocks argument is optional.
  assert.equal(mergeCalendarStays([booking], [unmatched]).length, 2);
});

test('manual blocks conflict with imported events as block blockers', () => {
  const block = { id: 'block-1', kind: 'block', label: 'حظر يدوي — صيانة', startDate: day('2026-12-12'), endDate: day('2026-12-20') };
  const plan = planCalendarSync({
    incoming: [imported('airbnb-9', '2026-12-10', '2026-12-15')],
    existingEvents: [],
    externalBlockers: [block],
  });
  assert.equal(plan.conflicts.length, 1);
  assert.equal(plan.conflicts[0].blockerType, 'block');
  assert.equal(plan.conflicts[0].blockerId, 'block-1');
});

test('uses the validated IP for the actual socket connection', async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/calendar' });
    response.end('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n');
  });
  server.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  try {
    const lookupImpl = async () => [{ address: '127.0.0.1', family: 4 }];
    const downloaded = await downloadCalendar(`http://calendar.test:${port}/feed.ics`, {
      lookupImpl,
      allowLocal: true,
    });
    assert.match(downloaded, /BEGIN:VCALENDAR/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
