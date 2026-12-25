/* global Buffer */
import { isIP } from 'node:net';

const DAY_MS = 86400000;

export function utcDay(year, month, day) {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  const date = new Date(Date.UTC(y, m - 1, d, 12));
  // Date.UTC silently normalizes values such as February 30. Reject them
  // instead of moving a reservation into a different valid-looking range.
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return date;
}

export function addUtcDays(date, days) {
  return new Date(new Date(date).getTime() + days * DAY_MS);
}

export function dateKeyUTC(date) {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return null;
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
}

export function rangesOverlap(aStart, aEnd, bStart, bEnd) {
  return new Date(aStart).getTime() < new Date(bEnd).getTime()
    && new Date(aEnd).getTime() > new Date(bStart).getTime();
}

function unfoldLines(text) {
  const physical = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const lines = [];
  for (const line of physical) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && lines.length > 0) {
      lines[lines.length - 1] += line.slice(1);
    } else {
      lines.push(line);
    }
  }
  return lines;
}

function propertyParts(line) {
  let colon = -1;
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') quoted = !quoted;
    if (line[i] === ':' && !quoted) { colon = i; break; }
  }
  if (colon < 0) return null;
  const left = line.slice(0, colon);
  const segments = left.split(';');
  const name = segments.shift().toUpperCase();
  const params = {};
  for (const segment of segments) {
    const eq = segment.indexOf('=');
    if (eq > 0) params[segment.slice(0, eq).toUpperCase()] = segment.slice(eq + 1).replace(/^"|"$/g, '');
  }
  return { name, params, value: line.slice(colon + 1) };
}

export function unescapeICalText(value) {
  return String(value || '')
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\');
}

export function escapeICalText(value) {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function parseICalDuration(value) {
  const match = String(value || '').trim().match(/^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i);
  if (!match) return null;
  const [, weeks = 0, days = 0, hours = 0, minutes = 0, seconds = 0] = match;
  const milliseconds = (((Number(weeks) * 7 + Number(days)) * 24 + Number(hours)) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000;
  if (milliseconds <= 0) return null;
  return Math.max(1, Math.ceil(milliseconds / DAY_MS));
}

function parseICalDate(value) {
  const clean = String(value || '').trim();
  let match = clean.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!match) match = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) return utcDay(match[1], match[2], match[3]);

  // Hotel feeds are normally VALUE=DATE. For DATE-TIME values we keep the
  // calendar day written by the platform (including its local TZID day) and
  // store it at noon UTC, matching Rent Flow's check-in/check-out model.
  match = clean.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(?:\.\d+)?(?:Z|[+-]\d{4})?$/);
  if (match) {
    if (Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6]) > 59) return null;
    return utcDay(match[1], match[2], match[3]);
  }
  return null;
}

/**
 * Small RFC 5545 reader for the part of iCal used by accommodation feeds.
 * Recurring events are intentionally skipped rather than expanding only
 * their first occurrence and accidentally leaving other nights available.
 */
export function parseICalendar(text) {
  const source = String(text || '');
  if (!/BEGIN:VCALENDAR/i.test(source) || !/END:VCALENDAR/i.test(source)) {
    throw new Error('الرابط لم يُرجع تقويماً iCal صالحاً');
  }

  const rawEvents = [];
  let current = null;
  for (const line of unfoldLines(source)) {
    if (/^BEGIN:VEVENT$/i.test(line.trim())) {
      current = {};
      continue;
    }
    if (/^END:VEVENT$/i.test(line.trim())) {
      if (current) rawEvents.push(current);
      current = null;
      continue;
    }
    if (!current) continue;
    const property = propertyParts(line);
    if (property) current[property.name] = property;
  }

  const events = [];
  let skipped = 0;
  for (const raw of rawEvents) {
    if (String(raw.TRANSP?.value || '').toUpperCase() === 'TRANSPARENT') {
      skipped++;
      continue;
    }

    const baseUid = unescapeICalText(raw.UID?.value).trim();
    if (!baseUid) throw new Error('التقويم يحتوي على حدث بدون معرّف UID؛ لم تتغير أي تواريخ');
    // Silently dropping a recurring series could open real busy nights. Fail
    // the whole snapshot instead, preserving every previously imported block.
    if (raw.RRULE) throw new Error(`التقويم يحتوي على أحداث متكررة (RRULE) غير مدعومة بعد (${baseUid})؛ لم تتغير أي تواريخ`);

    const status = String(raw.STATUS?.value || '').toUpperCase() === 'CANCELLED' ? 'cancelled' : 'active';
    const recurrenceId = raw['RECURRENCE-ID']?.value || '';
    const uid = recurrenceId ? `${baseUid}::${recurrenceId}` : baseUid;
    const startDate = raw.DTSTART ? parseICalDate(raw.DTSTART.value) : null;
    let endDate = raw.DTEND ? parseICalDate(raw.DTEND.value) : null;

    // Cancellations occasionally contain only UID+STATUS. The sync planner
    // fills their dates from the previously imported event.
    if (status === 'cancelled') {
      events.push({ uid: uid.slice(0, 500), status, startDate, endDate, summary: null, description: null });
      continue;
    }
    if (!startDate) throw new Error(`التقويم يحتوي على تاريخ بداية غير صالح (${baseUid})؛ لم تتغير أي تواريخ`);
    if (raw.DTEND && !endDate) throw new Error(`التقويم يحتوي على تاريخ نهاية غير صالح (${baseUid})؛ لم تتغير أي تواريخ`);

    if (!endDate && raw.DURATION) {
      const durationDays = parseICalDuration(raw.DURATION.value);
      if (!durationDays) throw new Error(`التقويم يحتوي على مدة غير صالحة (${baseUid})؛ لم تتغير أي تواريخ`);
      endDate = addUtcDays(startDate, durationDays);
    }
    if (!endDate) endDate = addUtcDays(startDate, 1);
    if (endDate.getTime() <= startDate.getTime()) {
      throw new Error(`التقويم يحتوي على نطاق تاريخ غير صالح (${baseUid})؛ لم تتغير أي تواريخ`);
    }

    events.push({
      uid: uid.slice(0, 500),
      summary: unescapeICalText(raw.SUMMARY?.value).trim().slice(0, 500) || null,
      description: unescapeICalText(raw.DESCRIPTION?.value).trim().slice(0, 4000) || null,
      startDate,
      endDate,
      status,
    });
  }

  return { events, skipped, total: rawEvents.length };
}

export function normalizeCalendarUrl(value) {
  let input = String(value || '').trim();
  if (/^webcal:\/\//i.test(input)) input = `https://${input.slice(9)}`;
  const url = new URL(input);
  if (!['https:', 'http:'].includes(url.protocol)) throw new Error('رابط التقويم يجب أن يبدأ بـ https:// أو webcal://');
  if (url.username || url.password) throw new Error('رابط التقويم يجب ألا يحتوي على اسم مستخدم أو كلمة مرور');
  url.hash = '';
  return url.toString();
}

export function isPrivateNetworkAddress(value) {
  const host = String(value || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home.arpa')) return true;

  const version = isIP(host);
  if (version === 4) {
    const parts = host.split('.').map(Number);
    return parts[0] === 0 || parts[0] === 10 || parts[0] === 127 || parts[0] >= 224
      || (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127)
      || (parts[0] === 169 && parts[1] === 254)
      || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
      || (parts[0] === 192 && parts[1] === 168)
      || (parts[0] === 192 && parts[1] === 0 && parts[2] === 0)
      || (parts[0] === 192 && parts[1] === 0 && parts[2] === 2)
      || (parts[0] === 198 && (parts[1] === 18 || parts[1] === 19))
      || (parts[0] === 198 && parts[1] === 51 && parts[2] === 100)
      || (parts[0] === 203 && parts[1] === 0 && parts[2] === 113);
  }
  if (version === 6) {
    if (host === '::' || host === '::1') return true;
    const ipv4Tail = host.match(/(?:^|:)((?:\d{1,3}\.){3}\d{1,3})$/);
    if (ipv4Tail && isIP(ipv4Tail[1]) === 4) return isPrivateNetworkAddress(ipv4Tail[1]);
    // No public unicast host needs an address beginning with ::. Rejecting
    // this family also covers canonical IPv4-mapped forms (::ffff:7f00:1).
    if (host.startsWith('::') || /^(?:0:){5}ffff:/.test(host)) return true;
    return /^(?:fc|fd|ff)/.test(host) || /^fe[89ab]/.test(host) || host.startsWith('2001:db8:');
  }
  return false;
}

export function assertPublicCalendarUrl(value, { allowLocal = false } = {}) {
  const url = new URL(normalizeCalendarUrl(value));
  if (allowLocal) return url;
  if (isPrivateNetworkAddress(url.hostname)) throw new Error('رابط التقويم يجب أن يشير إلى خدمة عامة');
  return url;
}

function foldLine(line) {
  if (Buffer.byteLength(line, 'utf8') <= 75) return line;
  let output = '';
  let part = '';
  let bytes = 0;
  for (const char of line) {
    const size = Buffer.byteLength(char, 'utf8');
    if (bytes + size > 75) {
      output += `${part}\r\n`;
      part = ` ${char}`;
      bytes = 1 + size;
    } else {
      part += char;
      bytes += size;
    }
  }
  return output + part;
}

function timestampUTC(date) {
  const d = new Date(date);
  const pad = (n) => String(n).padStart(2, '0');
  return `${dateKeyUTC(d)}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

/** Build a privacy-safe, all-day VCALENDAR. `endDate` stays exclusive. */
export function buildICalendar({ calendarName, events, now = new Date() }) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Rent Flow//Apartment Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeICalText(calendarName || 'Rent Flow')}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT15M',
    'X-PUBLISHED-TTL:PT15M',
  ];

  for (const event of events || []) {
    if (!event?.uid || event.status === 'cancelled') continue;
    const start = new Date(event.startDate);
    let end = new Date(event.endDate);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) continue;
    if (end.getTime() <= start.getTime()) end = addUtcDays(start, 1);
    lines.push(
      'BEGIN:VEVENT',
      `UID:${escapeICalText(event.uid)}`,
      `DTSTAMP:${timestampUTC(now)}`,
      `DTSTART;VALUE=DATE:${dateKeyUTC(start)}`,
      `DTEND;VALUE=DATE:${dateKeyUTC(end)}`,
      `SUMMARY:${escapeICalText(event.summary || 'Reserved - Rent Flow')}`,
      'STATUS:CONFIRMED',
      'TRANSP:OPAQUE',
      'SEQUENCE:0',
      'END:VEVENT',
    );
  }

  lines.push('END:VCALENDAR');
  return `${lines.map(foldLine).join('\r\n')}\r\n`;
}
