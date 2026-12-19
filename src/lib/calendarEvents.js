/** Shape an external calendar event like a stay for the availability grids. */

// Platform feeds routinely carry the original reservation URL in the event
// description or summary. Only http(s) links are ever accepted.
const URL_PATTERN = /https?:\/\/[^\s<>"'()[\]]+/gi;

export function extractReservationUrl(...texts) {
  for (const text of texts) {
    if (!text) continue;
    const matches = String(text).match(URL_PATTERN) || [];
    for (const raw of matches) {
      // Trailing punctuation from prose ("see https://x.com/a.b.") is not
      // part of the link.
      const candidate = raw.replace(/[.,;:!؟?،'"]+$/, '');
      try {
        const url = new URL(candidate);
        if (url.protocol === 'http:' || url.protocol === 'https:') return url.toString();
      } catch {
        // Not a parseable URL — keep looking.
      }
    }
  }
  return '';
}

export function calendarEventToStay(event) {
  const platform = event.platform || 'تقويم خارجي';
  const summary = String(event.summary || '').trim();
  return {
    id: `calendar-${event.id}`,
    apartmentId: event.apartmentId,
    residentName: summary ? `${platform}: ${summary}` : `حجز ${platform}`,
    residentId: 'external',
    phone: '',
    pricePerNight: 0,
    totalPrice: 0,
    startDate: event.startDate,
    endDate: event.endDate,
    status: 'active',
    source: platform,
    notes: event.description || '',
    payments: [],
    isCalendarExternal: true,
    calendarEventId: event.id,
    calendarConnectionId: event.connectionId,
    matchedBookingId: event.matchedBookingId || null,
    reservationUrl: extractReservationUrl(event.description, event.summary),
  };
}

/** A manual availability block, shaped like a stay so both grids render it. */
export function calendarBlockToStay(block) {
  const reason = String(block.reason || '').trim();
  return {
    id: `block-${block.id}`,
    apartmentId: block.apartmentId,
    residentName: reason ? `حظر: ${reason}` : 'حظر يدوي',
    residentId: 'manual-block',
    phone: '',
    pricePerNight: 0,
    totalPrice: 0,
    startDate: block.startDate,
    endDate: block.endDate,
    status: 'active',
    source: 'حظر يدوي',
    notes: reason,
    payments: [],
    isAvailabilityBlock: true,
    blockId: block.id,
  };
}

/**
 * Everything that occupies dates in the availability grids: real bookings,
 * unmatched external events, and manual blocks. An event matched to a
 * booking is excluded — the booking already supplies those dates, so showing
 * both would duplicate the stay.
 */
export function mergeCalendarStays(bookings, calendarEvents, blocks) {
  const external = (calendarEvents || [])
    .filter((event) => event.status === 'active' && !event.matchedBookingId)
    .map(calendarEventToStay);
  const manual = (blocks || []).map(calendarBlockToStay);
  return [...(bookings || []), ...external, ...manual];
}