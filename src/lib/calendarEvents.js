/** Shape an external calendar event like a stay for the availability grids. */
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
  };
}

export function mergeCalendarStays(bookings, calendarEvents) {
  const external = (calendarEvents || [])
    .filter((event) => event.status === 'active')
    .map(calendarEventToStay);
  return [...(bookings || []), ...external];
}
