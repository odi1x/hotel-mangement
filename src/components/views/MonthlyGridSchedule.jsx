import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Building2, ChevronDown } from 'lucide-react';
import { stayTone } from '../../lib/stayTone';
import { formatSAR } from '../../lib/paymentUtils';
import { floorDay, positionStays, blockedNights, freeBounds, clampRange } from '../../lib/halfDay';
import useOrderDrag from '../../lib/useOrderDrag';
import OrderGrip from '../ui/OrderGrip';

/**
 * MonthlyGridSchedule — the second layout for جدول التوفر.
 *
 * The timeline answers "what happens on this span of days" — it is the right
 * shape for a front desk scanning the next 30 days. But when a property has
 * many units across several buildings, the question becomes "how is this
 * building's month shaped?" — and a month is easier to read as a calendar
 * than as a strip.
 *
 * So this view groups units by building/location. Under each building name
 * there is a RAIL of the building's units — one small photo plate each — and
 * exactly one of them is open, showing its month grid. The photo is the
 * index; the calendar is the answer. Listing every unit's calendar at once
 * put four full calendars on screen where the operator needs one.
 *
 *   - The plate shows the unit's photo; the name surfaces on hover/focus
 *     (and stays for the open unit) so the rail itself stays quiet.
 *   - Day cells carry the day number and the nightly price.
 *   - Reservations render as continuous rounded pills that span the days
 *     they occupy, breaking only at a week boundary (the way a calendar
 *     grid physically has to break).
 *   - An empty day opens the booking form; a booked day opens that
 *     booking's details. Dragging across empty days creates a stay.
 *
 * Two things make this view work like a real front-desk instrument:
 *
 *   1. NOON. A day is two halves — a guest leaves in the morning and
 *      arrives in the afternoon — so the grid has fourteen tracks, not
 *      seven, and every cell carries a hairline at its middle. A stay runs
 *      from the middle of its first day to the middle of its last, and two
 *      stays that meet on the same day touch at that line instead of
 *      landing on top of each other. Stays that really do overlap (a
 *      double booking) are stacked in separate lanes.
 *
 *   2. THE DESK'S OWN ORDER. Buildings and units can be dragged into the
 *      order the desk wants, and that order is shared with the timeline.
 *
 * It is deliberately a separate component: the timeline keeps its own
 * shape and remains the default layout.
 *
 * Geometry notes (the fiddly part):
 *   - The grid is a CSS grid with fourteen columns — two per day — and one
 *     row per week of the month. Because the app is RTL, grid column 1 is
 *     the RIGHT-most column, and Sunday sits in column 1 — matching the
 *     mini calendar in the toolbar, so the two read as the same calendar.
 *     A day's first track is its morning (the RIGHT half of the cell), its
 *     second track is its afternoon (the LEFT half).
 *   - Every cell and every pill is placed explicitly (grid-row /
 *     grid-column), which is what lets a pill overlap the day cells it
 *     covers.
 *   - A booking that crosses a week boundary becomes two pills. The first
 *     keeps its rounded "start" edge, the last keeps its rounded "end"
 *     edge, and the joint between them stays square so the run reads as
 *     one continuous reservation.
 */

const WEEKDAYS_FULL = ['أحد', 'إثن', 'ثلا', 'أرب', 'خمي', 'جمع', 'سبت'];
const WEEKDAYS_MINI  = ['أ', 'ن', 'ث', 'ر', 'خ', 'ج', 'س'];

const pad2 = (n) => String(n).padStart(2, '0');
const fmtDate = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

/**
 * Lay out every stay of every unit in half-day geometry.
 *
 * Returns a Map keyed by apartment id:
 *   { items, laneCount, blocked, segments, rowLanes, nightBooking }
 *
 *   items        — the stays, positioned in half-days and given a lane
 *   blocked      — Set of cell index — days whose NIGHT is already sold
 *   segments     — the stays cut into one piece per week row
 *   rowLanes     — how many lanes each week row needs
 *   nightBooking — Map of cell index → the stay that keeps that night
 */
function buildUnitLayout(bookings, cells, weekCount, units) {
  const map = new Map();
  if (!cells.length) return map;

  const gridStart = floorDay(cells[0].date);
  const gridEnd = floorDay(cells[cells.length - 1].date);

  units.forEach((unit) => {
    const list = (bookings || []).filter((b) => b.apartmentId === unit.id);
    const { items, laneCount } = positionStays(list, gridStart, gridEnd);
    const blocked = blockedNights(list, gridStart, gridEnd);

    // A stay is cut into one piece per week row: a calendar can only show
    // a run that fits inside one line.
    const segments = [];
    const rowLanes = new Array(weekCount).fill(0);
    items.forEach((it) => {
      for (let w = 0; w < weekCount; w++) {
        const rowFirst = w * 7;
        const rowLast = rowFirst + 6;
        const from = Math.max(it.from, rowFirst * 2);
        const to = Math.min(it.to, rowLast * 2 + 1);
        if (from > to) continue;
        segments.push({
          ...it,
          row: w + 2,
          from,
          to,
          starts: it.enters && from === it.from,
          ends: it.leaves && to === it.to,
        });
        rowLanes[w] = Math.max(rowLanes[w], it.lane + 1);
      }
    });

    // Which stay keeps the night of each cell. A day whose guest only
    // checks out that morning is still free for an arrival that afternoon.
    const nightBooking = new Map();
    items.forEach((it) => {
      for (let d = it.startDay; d < it.endDay; d++) {
        const idx = d - gridStart;
        if (idx >= 0 && idx < cells.length && !nightBooking.has(idx)) nightBooking.set(idx, it.booking);
      }
    });

    map.set(unit.id, { items, laneCount, blocked, segments, rowLanes, nightBooking });
  });

  return map;
}

/** The mark on a plate that has no photo — its own number if it has one. */
function plateFallback(name) {
  const digits = (name || '').match(/\d+/);
  if (digits) return digits[0].slice(0, 3);
  return (name || '?').trim().charAt(0);
}

export default function MonthlyGridSchedule({
  groups,
  bookings,
  month,
  darkMode,
  canSeePrices,
  canBook,
  canReorder,
  onReorderUnits,
  onReorderLocations,
  onOpenBooking,
  onRangeSelected,
  onOpenBookingDetails,
}) {
  // The building sections start FOLDED. The monthly grid is a long page —
  // one calendar per building — and the desk opens the building it is
  // working on rather than scrolling past every other one. A building the
  // desk opens is remembered until the page is closed.
  const [collapsed, setCollapsed] = useState({});
  // Which unit is open inside each building. Defaults to the building's
  // first unit so the screen opens on a real calendar instead of a void.
  const [openUnits, setOpenUnits] = useState({});
  // The drag in progress: { aptId, anchor, lo, hi } — cell indices, not
  // dates.
  const [drag, setDrag] = useState(null);

  const dragRef = useRef(null);
  const suppressClickRef = useRef(false);
  const onOpenBookingRef = useRef(onOpenBooking);
  const onRangeSelectedRef = useRef(onRangeSelected);

  useEffect(() => { onOpenBookingRef.current = onOpenBooking; }, [onOpenBooking]);
  useEffect(() => { onRangeSelectedRef.current = onRangeSelected; }, [onRangeSelected]);

  const year = month.getFullYear();
  const mon = month.getMonth();
  const daysInMonth = new Date(year, mon + 1, 0).getDate();
  const firstDow = new Date(year, mon, 1).getDay();
  const weekCount = Math.ceil((firstDow + daysInMonth) / 7);

  // The month skeleton — identical for every unit, so it's computed once.
  const cells = useMemo(() => {
    const out = [];
    const gridStart = new Date(year, mon, 1 - firstDow);
    for (let i = 0; i < weekCount * 7; i++) {
      const d = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
      out.push({
        date: d,
        day: d.getDate(),
        inMonth: d.getMonth() === mon,
        row: Math.floor(i / 7) + 2, // row 1 is the weekday header
        col: (i % 7) + 1,
      });
    }
    return out;
  }, [year, mon, firstDow, weekCount]);

  const allUnits = useMemo(
    () => (groups || []).flatMap((g) => g.units || []),
    [groups]
  );

  const byUnit = useMemo(
    () => buildUnitLayout(bookings, cells, weekCount, allUnits),
    [allUnits, bookings, cells, weekCount]
  );

  const locationIds = useMemo(() => (groups || []).map((g) => g.key), [groups]);

  const locationDrag = useOrderDrag({
    ids: locationIds,
    disabled: !canReorder,
    nameOf: (key) => (groups || []).find((g) => g.key === key)?.name || key,
    onReorder: onReorderLocations,
  });

  const todayDay = floorDay(new Date());

  // A building with no answer in the map is folded.
  const isCollapsedFor = (key) => (collapsed[key] === undefined ? true : !!collapsed[key]);
  const allCollapsed = groups.length > 0 && groups.every((g) => isCollapsedFor(g.key));

  const toggleGroup = (key) => setCollapsed((prev) => ({ ...prev, [key]: !isCollapsedFor(key) }));
  const toggleAll = () => {
    if (allCollapsed) {
      const next = {};
      groups.forEach((g) => { next[g.key] = false; });
      setCollapsed(next);
      return;
    }
    const next = {};
    groups.forEach((g) => { next[g.key] = true; });
    setCollapsed(next);
  };

  /* ---- range drag -------------------------------------------------- */

  // The live drag lives in a ref, not in state: the run is read the moment
  // the button comes up, and a drag that starts and ends inside one frame
  // must not depend on a render having happened in between.
  const handleDragStart = useCallback((aptId, idx) => {
    suppressClickRef.current = false;
    const layout = byUnit.get(aptId);
    // A night that is already sold cannot be part of a new stay.
    if (!layout || layout.blocked.has(idx)) return;
    dragRef.current = { aptId, anchor: idx, lo: idx, hi: idx };
    setDrag(dragRef.current);
  }, [byUnit]);

  const handleDragEnter = useCallback((aptId, idx) => {
    const cur = dragRef.current;
    if (!cur || cur.aptId !== aptId) return;
    const layout = byUnit.get(aptId);
    const bounds = freeBounds(cur.anchor, layout?.blocked || new Set(), cells.length - 1);
    const next = clampRange(cur.anchor, idx, bounds);
    dragRef.current = { ...cur, lo: next.lo, hi: next.hi };
    setDrag(dragRef.current);
  }, [byUnit, cells.length]);

  const handleCellClick = useCallback((aptId, dateStr) => {
    // A drag that ended on this cell already opened the booking form for
    // the whole run — the click that follows it must not open a second one.
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    onOpenBookingRef.current({ apartmentId: aptId, startDate: dateStr });
  }, []);

  // The run is read when the button comes up, so a drag across a whole
  // fortnight becomes one stay rather than two.
  useEffect(() => {
    const up = () => {
      const cur = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (!cur || cur.lo === cur.hi) return;

      const first = cells[cur.lo];
      const last = cells[cur.hi];
      if (!first || !last) return;

      suppressClickRef.current = true;
      // A dragged range ends in the parent's "booking or block" choice —
      // not directly in the booking form. A single click keeps its direct
      // booking flow (handled by the cell's onClick).
      const payload = {
        apartmentId: cur.aptId,
        startDate: fmtDate(first.date),
        endDate: fmtDate(last.date),
      };
      if (onRangeSelectedRef.current) onRangeSelectedRef.current(payload);
      else onOpenBookingRef.current(payload);
    };
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
  }, [cells]);

  if (!groups.length) {
    return (
      <div className="flex-1 min-h-0 overflow-y-auto bg-canvas dark:bg-surface-dark">
        <div className="text-center py-16 text-muted dark:text-body-dark font-medium">لا توجد وحدات لعرضها</div>
      </div>
    );
  }

  return (
    /* No overflow here on purpose: this root must not become a scroll
       container, or the sticky summary strip and the sticky unit rail
       would be trapped inside a box that never scrolls. The availability
       panel in AvailabilityView is the one scrollport for this view. */
    <div className="bg-canvas dark:bg-surface-dark">
      {/* Summary strip — sticky so the collapse-all control stays reachable
          while scrolling a long property. */}
      <div className="sticky top-0 z-10 flex items-center gap-3 px-3 md:px-4 py-2 bg-canvas/90 dark:bg-surface-dark/90 backdrop-blur-sm border-b border-hairline-soft dark:border-hairline-dark-soft">
        <span className="text-xs text-muted dark:text-body-dark">
          {allUnits.length} وحدة · {groups.length} موقع
        </span>
        <button
          type="button"
          onClick={toggleAll}
          className="mr-auto text-xs font-semibold text-accent-strong hover:underline underline-offset-2 transition-colors"
        >
          {allCollapsed ? 'فتح الكل' : 'طي الكل'}
        </button>
      </div>

      <div className="p-3 md:p-4 space-y-5">
        {groups.map((group, gi) => {
          const isCollapsed = isCollapsedFor(group.key);
          const openId = openUnits[group.key] || group.units[0]?.id;
          const openApt = group.units.find((u) => u.id === openId);
          const panelId = `mg-cal-${gi}`;

          return (
            <section
              key={group.key}
              ref={locationDrag.register(group.key)}
              data-dragging={locationDrag.dragId === group.key ? 'true' : 'false'}
              className="ord-item"
            >
              <div className="ord-row flex items-center gap-1 rounded-lg bg-surface-card dark:bg-surface-dark-elevated border border-hairline dark:border-hairline-dark-soft px-2 py-1.5">
                {canReorder && (
                  <OrderGrip
                    label={`إعادة ترتيب ${group.name}`}
                    dragProps={locationDrag.gripProps(group.key)}
                    active={locationDrag.dragId === group.key}
                  />
                )}
                <button
                  type="button"
                  onClick={() => toggleGroup(group.key)}
                  aria-expanded={!isCollapsed}
                  className="flex-1 min-w-0 flex items-center gap-2.5 text-right transition-colors active:scale-[0.99]"
                >
                  <ChevronDown
                    size={16}
                    aria-hidden="true"
                    className={`shrink-0 text-muted transition-transform duration-200 ${isCollapsed ? 'rotate-90' : 'rotate-0'}`}
                    style={{ transitionTimingFunction: 'var(--ease-out)' }}
                  />
                  <Building2 size={16} aria-hidden="true" className="shrink-0 text-muted" />
                  <span className="text-sm font-semibold text-ink dark:text-white truncate">{group.name}</span>
                </button>
                <span className="text-2xs font-semibold text-muted dark:text-body-dark shrink-0">
                  {group.units.length} وحدة
                </span>
              </div>

              <div className="mg-collapse" data-collapsed={isCollapsed ? 'true' : 'false'}>
                <div className="overflow-hidden min-h-0">
                  {/* The rail of units, and the one calendar they open. */}
                  <div className="pt-3 grid gap-3 md:gap-4 md:grid-cols-[auto_minmax(0,1fr)] items-start">
                    <UnitRail
                      group={group}
                      panelId={panelId}
                      openId={openId}
                      canReorder={canReorder}
                      onSelect={(id) => setOpenUnits((prev) => ({ ...prev, [group.key]: id }))}
                      onReorder={(from, to) => onReorderUnits(group.key, from, to)}
                    />

                    <div className="min-w-0">
                      {openApt ? (
                        <UnitMonthCard
                          apt={openApt}
                          cells={cells}
                          weekCount={weekCount}
                          layout={byUnit.get(openApt.id)}
                          drag={drag}
                          darkMode={darkMode}
                          canSeePrices={canSeePrices}
                          canBook={canBook}
                          todayDay={todayDay}
                          onDragStart={handleDragStart}
                          onDragEnter={handleDragEnter}
                          onCellClick={handleCellClick}
                          onOpenBookingDetails={onOpenBookingDetails}
                        />
                      ) : (
                        <div className="rounded-lg border border-dashed border-hairline dark:border-hairline-dark px-4 py-12 text-center">
                          <p className="text-sm font-semibold text-ink dark:text-white">اختر وحدة</p>
                          <p className="text-xs text-muted dark:text-body-dark mt-1">اضغط صورة الوحدة لعرض تقويمها</p>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </section>
          );
        })}
      </div>
      <span className="sr-only" aria-live="polite">{locationDrag.liveMessage}</span>
    </div>
  );
}

/* ---------------- the rail of one building's units ---------------- */

function UnitRail({ group, panelId, openId, canReorder, onSelect, onReorder }) {
  const ids = useMemo(() => group.units.map((u) => u.id), [group.units]);

  const drag = useOrderDrag({
    ids,
    disabled: !canReorder,
    nameOf: (id) => group.units.find((u) => u.id === id)?.name || 'وحدة',
    onReorder,
  });

  return (
    <div
      className="mg-rail md:w-[72px] grid grid-cols-5 gap-2 md:grid-cols-1"
      role="group"
      aria-label={`وحدات ${group.name}`}
    >
      {group.units.map((apt) => {
        return (
          <div
            key={apt.id}
            ref={drag.register(apt.id)}
            data-dragging={drag.dragId === apt.id ? 'true' : 'false'}
            className="ord-item relative"
          >
            <UnitPlate
              apt={apt}
              active={apt.id === openId}
              panelId={panelId}
              onSelect={() => onSelect(apt.id)}
            />
            {canReorder && (
              <OrderGrip
                label={`إعادة ترتيب ${apt.name}`}
                dragProps={drag.gripProps(apt.id)}
                active={drag.dragId === apt.id}
                className="absolute top-1 start-1 z-10 rounded-md bg-canvas/85 backdrop-blur-sm"
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

/* ---------------- one unit in the rail ---------------- */

function UnitPlate({ apt, active, panelId, onSelect }) {
  const photo = apt.coverPhoto || (apt.images && apt.images[0]) || null;

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-expanded={active}
      aria-controls={panelId}
      aria-label={apt.name}
      data-active={active ? 'true' : 'false'}
      className={`mg-plate relative block w-full aspect-square rounded-lg overflow-hidden border transition-[transform,box-shadow] duration-150 active:scale-[0.97] motion-reduce:transition-none ${
        active
          ? 'border-accent ring-2 ring-accent/25'
          : 'border-hairline dark:border-hairline-dark'
      }`}
    >
      {photo ? (
        <img src={photo} alt="" loading="lazy" className="w-full h-full object-cover" />
      ) : (
        <span
          className="w-full h-full flex items-center justify-center text-xs font-bold tabular-nums bg-surface-soft dark:bg-surface-dark-elevated text-body dark:text-body-dark"
        >
          {plateFallback(apt.name)}
        </span>
      )}      <span className="mg-plate-name pointer-events-none absolute inset-x-0 bottom-0 bg-ink/85 text-white text-[10px] font-semibold leading-tight px-1.5 py-1 truncate">
        {apt.name}
      </span>
    </button>
  );
}

/* ---------------- one unit's month ---------------- */

function UnitMonthCard({
  apt,
  cells,
  weekCount,
  layout,
  drag,
  darkMode,
  canSeePrices,
  canBook,
  todayDay,
  onDragStart,
  onDragEnter,
  onCellClick,
  onOpenBookingDetails,
}) {
  const basePrice = Number(apt.basePrice) || 0;

  const cellBg = (isToday, isWeekend) => {
    if (isToday) return darkMode ? 'rgb(var(--accent-rgb) / 0.13)' : 'rgb(var(--accent-rgb) / 0.06)';
    if (isWeekend) return darkMode ? 'rgba(255,255,255,0.035)' : 'rgba(17,17,17,0.028)';
    return undefined;
  };

  const data = layout || { items: [], laneCount: 1, blocked: new Set(), segments: [], rowLanes: new Array(weekCount).fill(1), nightBooking: new Map() };

  // The stay being drawn, cut into one piece per week row — the same
  // shape the reservation itself will have: it begins in the middle of
  // the arrival day (the afternoon half — the left one, because the
  // calendar runs right to left) and ends in the middle of the departure
  // day (the morning half — the right one). The rounded cap is the whole
  // sign; there is no line in the middle of a cell.
  const selSegments = useMemo(() => {
    if (!drag || drag.aptId !== apt.id) return [];
    const out = [];
    // The stay starts in the afternoon of its first day (the track after
    // the morning one) and ends in the morning of its last day.
    const first = 2 * drag.lo + 1;
    const last = Math.max(first, 2 * drag.hi);
    for (let w = 0; w < weekCount; w++) {
      const rowFirst = w * 14;
      const from = Math.max(first, rowFirst);
      const to = Math.min(last, rowFirst + 13);
      if (from > to) continue;
      out.push({
        row: w + 2,
        from,
        to,
        starts: from === first,
        ends: to === last,
      });
    }
    return out;
  }, [drag, apt.id, weekCount]);

  // A week row grows when two stays really do overlap in it.
  const rowHeights = data.rowLanes.map(
    (lanes) => `calc(var(--mg-row-h) + (var(--mg-pill-h) + 3px) * ${Math.max(0, lanes - 1)})`
  );

  return (
    <article className="rounded-lg border border-hairline dark:border-hairline-dark bg-canvas dark:bg-surface-dark overflow-hidden">
      {/* Unit header */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-hairline-soft dark:border-hairline-dark-soft">
        <span className="text-sm font-semibold text-ink dark:text-white truncate">{apt.name}</span>
        {apt.type && (
          <span className="text-2xs text-muted-soft dark:text-body-dark truncate shrink-0">{apt.type}</span>
        )}
        {canSeePrices && basePrice > 0 && (
          <span className="mr-auto text-2xs font-semibold text-muted dark:text-body-dark tabular-nums shrink-0">
            {formatSAR(basePrice)} ر.س
          </span>
        )}
      </div>

      {/* The month grid — weekday header + week rows share one grid so the
          columns can never drift apart. Fourteen tracks: two per day. */}
      <div
        className="mg-grid grid"
        style={{
          gridTemplateColumns: 'repeat(14, minmax(0, 1fr))',
          gridTemplateRows: `auto ${rowHeights.join(' ')}`,
        }}
      >
        {WEEKDAYS_FULL.map((label, i) => (
          <div
            key={label}
            style={{ gridRow: 1, gridColumn: `${1 + 2 * i} / span 2` }}
            className={`text-center text-2xs font-semibold text-muted-soft dark:text-body-dark py-1.5
              ${i < 6 ? 'border-l border-hairline-soft dark:border-hairline-dark-soft' : ''}`}
          >
            <span className="md:hidden">{WEEKDAYS_MINI[i]}</span>
            <span className="hidden md:inline">{label}</span>
          </div>
        ))}

        {/* Day cells */}
        {cells.map((cell) => {
          const key = `${cell.row}:${cell.col}`;
          const idx = (cell.row - 2) * 7 + (cell.col - 1);
          const booking = data.nightBooking.get(idx);
          const isToday = floorDay(cell.date) === todayDay;
          const isWeekend = cell.date.getDay() === 5 || cell.date.getDay() === 6;
          const isLastCol = cell.col === 7;
          const isLastRow = cell.row === weekCount + 1;

          const dateLabel = cell.date.toLocaleDateString('ar-EG', { day: 'numeric', month: 'long' });
          const ariaLabel = booking
            ? `${dateLabel} — ${booking.residentName} — ${booking.status === 'pending' ? 'طلب معلّق' : 'محجوز'}`
            : `${dateLabel} — متاح`;

          const cellClasses = [
            'relative flex flex-col justify-start p-1 select-none min-w-0',
            isLastCol ? '' : 'border-l border-hairline-soft dark:border-hairline-dark-soft',
            isLastRow ? '' : 'border-b border-hairline-soft dark:border-hairline-dark-soft',
          ].join(' ');

          // The number and the price share one line at the top of the cell.
          // Split across opposite corners they read as two separate things
          // on a wide grid — and the price cannot sit under the number
          // either, because the bottom of the cell belongs to the booking
          // pill.
          const inner = (
            <span className="flex items-center gap-1.5 min-w-0">
              <span
                className={`text-[11px] leading-none font-semibold tabular-nums shrink-0 ${
                  isToday
                    ? 'bg-accent text-white rounded-full w-5 h-5 flex items-center justify-center'
                    : cell.inMonth
                      ? 'text-body dark:text-body-dark'
                      : 'text-muted-soft/70 dark:text-[#4a4a4a]'
                }`}
              >
                {cell.day}
              </span>
              {!booking && cell.inMonth && canSeePrices && basePrice > 0 && (
                <span className="text-[9px] leading-none font-medium text-muted-soft dark:text-body-dark tabular-nums truncate">
                  {formatSAR(basePrice)}
                </span>
              )}
            </span>
          );

          const style = {
            gridRow: cell.row,
            gridColumn: `${1 + 2 * (cell.col - 1)} / span 2`,
            backgroundColor: cell.inMonth
              ? cellBg(isToday, isWeekend)
              : (darkMode ? 'rgba(255,255,255,0.028)' : 'rgba(17,17,17,0.022)'),
          };

          if (!cell.inMonth) {
            return (
              <div key={key} style={style} className={cellClasses} aria-hidden="true">
                {inner}
              </div>
            );
          }

          // The night is taken — the stay itself is the button, so there is
          // no second control hiding under it.
          if (booking) {
            return (
              <div key={key} style={style} className={cellClasses}>
                {inner}
              </div>
            );
          }

          if (!canBook) {
            return (
              <div key={key} style={style} className={cellClasses}>
                {inner}
              </div>
            );
          }

          return (
            <button
              key={key}
              type="button"
              style={style}
              title={ariaLabel}
              aria-label={ariaLabel}
              onMouseDown={(ev) => { ev.preventDefault(); onDragStart(apt.id, idx); }}
              onMouseEnter={() => onDragEnter(apt.id, idx)}
              onClick={() => onCellClick(apt.id, fmtDate(cell.date))}
              className={`${cellClasses} text-right transition-colors active:scale-[0.97]
                hover:bg-surface-soft dark:hover:bg-surface-dark-elevated/60 cursor-pointer`}
            >
              {inner}
            </button>
          );
        })}

        {/* The stay being drawn — it already has the shape it will keep. */}
        {selSegments.map((seg) => {
          const rowFirstHalf = (seg.row - 2) * 14;
          return (
            <div
              key={`sel-${seg.row}`}
              className="stay-preview"
              style={{
                gridRow: seg.row,
                gridColumn: `${1 + (seg.from - rowFirstHalf)} / span ${seg.to - seg.from + 1}`,
                height: 'var(--mg-pill-h)',
                alignSelf: 'end',
                marginBottom: '3px',
                zIndex: 1,
                borderStartStartRadius: seg.starts ? '999px' : 0,
                borderEndStartRadius: seg.starts ? '999px' : 0,
                borderStartEndRadius: seg.ends ? '999px' : 0,
                borderEndEndRadius: seg.ends ? '999px' : 0,
              }}
            ></div>
          );
        })}

        {/* Reservation pills — painted over the cells they cover. */}
        {data.segments.map((seg) => {
          const b = seg.booking;
          const isPending = b.status === 'pending';
          const isCurrent = !isPending && seg.startDay <= todayDay && seg.endDay >= todayDay;
          const isPast = !isPending && seg.endDay < todayDay;

          // The state of the stay, not the colour of its room: black for
          // the ones still to come, grey for the ones that are over, and
          // the accent for the room somebody is in right now.
          const tone = stayTone({ pending: isPending, current: isCurrent, past: isPast, blocked: b.isAvailabilityBlock, darkMode });

          const nights = Math.max(1, seg.endDay - seg.startDay);
          const statusTxt = b.isAvailabilityBlock ? 'محظور يدوياً' : isPending ? 'طلب معلّق' : isCurrent ? 'مقيم حالياً' : isPast ? 'مغادر' : 'قادم';
          const tip = `${apt.name} — ${b.residentName}\n${new Date(b.startDate).toLocaleDateString('ar-EG')} ← ${new Date(b.endDate).toLocaleDateString('ar-EG')} · ${nights} ليالٍ\n${canSeePrices && !b.isCalendarExternal && !b.isAvailabilityBlock ? `${formatSAR(b.pricePerNight)} ر.س/ليلة · ` : ''}${statusTxt}`;

          const lanes = data.rowLanes[seg.row - 2] || 1;
          // Every week row shares the same fourteen tracks, so a segment
          // has to be placed relative to the start of its own row — the
          // month-absolute half-day index would push it off the grid.
          const rowFirstHalf = (seg.row - 2) * 14;

          return (
            <button
              key={`${b.id}-${seg.row}-${seg.from}`}
              type="button"
              style={{
                gridRow: seg.row,
                gridColumn: `${1 + (seg.from - rowFirstHalf)} / span ${seg.to - seg.from + 1}`,
                height: 'var(--mg-pill-h)',
                alignSelf: 'end',
                marginBottom: `calc(3px + (var(--mg-pill-h) + 3px) * ${Math.max(0, lanes - 1 - seg.lane)})`,
                backgroundColor: isPending ? 'transparent' : tone.bg,
                color: isPending ? undefined : tone.tx,
                border: isPending
                  ? `1px dashed ${darkMode ? '#4a463f' : '#d6d3d1'}`
                  : `1px solid ${tone.bd}`,
                ...(b.isAvailabilityBlock ? {
                  backgroundImage: `repeating-linear-gradient(45deg, transparent, transparent 2px, ${darkMode ? 'rgba(255,255,255,0.3)' : 'rgba(0,0,0,0.25)'} 2px, ${darkMode ? 'rgba(255,255,255,0.3)' : 'rgba(0,0,0,0.25)'} 4px)`,
                  backgroundSize: '6px 6px',
                } : {}),
                // The rounded cap is the whole sign of noon: the stay
                // begins in the middle of its first day (the afternoon
                // half — the left one, because the calendar runs right to
                // left) and ends in the middle of its last day (the
                // morning half — the right one). The joint where a stay
                // breaks over a week boundary stays square, so the run
                // still reads as one reservation.
                borderStartStartRadius: seg.starts ? '999px' : 0,
                borderEndStartRadius: seg.starts ? '999px' : 0,
                borderStartEndRadius: seg.ends ? '999px' : 0,
                borderEndEndRadius: seg.ends ? '999px' : 0,
                paddingInlineStart: seg.starts ? '12px' : undefined,
                paddingInlineEnd: seg.ends ? '8px' : undefined,
              }}
              title={tip}
              aria-label={tip.replace(/\n/g, ' — ')}
              onClick={() => onOpenBookingDetails(b)}
              className={`stay-pill z-[1] flex items-center gap-1 px-1.5 overflow-hidden text-right transition-[filter] hover:brightness-95 ${isPending ? 'bg-transparent text-muted border border-dashed border-hairline dark:text-body-dark dark:border-[#4a463f]' : ''}`}
            >
              {isCurrent && !b.isAvailabilityBlock && (
                <span className="w-1.5 h-1.5 rounded-full bg-white/90 shrink-0" />
              )}
              <span className="stay-pill-label flex items-center gap-1 min-w-0">
                <span className="text-[10px] md:text-[11px] font-semibold truncate leading-none">{b.residentName}</span>
                {canSeePrices && !b.isCalendarExternal && !b.isAvailabilityBlock && (
                  <span className="text-[9px] md:text-[10px] font-medium opacity-70 shrink-0 tabular-nums leading-none">
                    {formatSAR(b.pricePerNight)}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
    </article>
  );
}
