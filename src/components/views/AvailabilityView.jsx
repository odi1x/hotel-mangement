import {  useState, useMemo , useRef, useEffect, useCallback, Fragment } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, ChevronLeft, Calendar, Plus, Home, User, Phone, Receipt, X, MessageSquare, Filter, Wallet, MessageCircle, GanttChart, LayoutGrid, Ban, ExternalLink, CalendarPlus } from 'lucide-react';
import toast from 'react-hot-toast';
import { useData } from '../../context/DataContext';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import { sanitizePhone } from '../../lib/phoneUtils';
import { computeBookingTotals, formatSAR } from '../../lib/paymentUtils';
import { buildWhatsAppUrl } from '../../lib/documentShare';
import { floorDay, positionStays, blockedNights, freeBounds, clampRange } from '../../lib/halfDay';
import { applyOrder, loadOrder, saveOrder, orderScope, locationKey, moveWithin, NO_LOCATION } from '../../lib/availabilityOrder';
import { stayTone } from '../../lib/stayTone';
import useOrderDrag from '../../lib/useOrderDrag';
import { mergeCalendarStays } from '../../lib/calendarEvents';
import BlockDatesModal from '../ui/BlockDatesModal';
import PaymentStatusBadge from '../ui/PaymentStatusBadge';
import PaymentLedgerModal from '../ui/PaymentLedgerModal';
import OrderGrip from '../ui/OrderGrip';
import SegmentedControl from '../ui/SegmentedControl';
import MonthlyGridSchedule from './MonthlyGridSchedule';

const EMPTY_ORDER = { locations: [], units: {} };

export default function AvailabilityView({ openBookingForm }) {
  const { apartments, bookings, calendarEvents, availabilityBlocks, updateBooking, deleteAvailabilityBlock, loading } = useData();
  const { user } = useAuth();
  const canSeePrices = user?.role === 'admin' || user?.permissions?.canViewPrices !== false;
  const { darkMode } = useTheme();
  const [currentDate, setCurrentDate] = useState(new Date());
  const [viewMode, setViewMode] = useState('month');
  // Which LAYOUT the page renders: the timeline strip ('timeline', the
  // default and unchanged) or the per-unit month grid ('monthly').
  const [layout, setLayout] = useState('timeline');
  const [filterOpen, setFilterOpen] = useState(false);
  const [pickerMonth, setPickerMonth] = useState(new Date());
  const [unitFilter, setUnitFilter] = useState([]); // [] = all units
  // The stay being drawn by a drag: { aptId, anchor, lo, hi } — day
  // indices in the visible range, clipped to the nights still free.
  const [dragSel, setDragSel] = useState(null);
  const filterRef = useRef(null);
  const dragRef = useRef(null);
  const pad2 = (n) => String(n).padStart(2, '0');
  const fmtDate = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

  // External events and manual blocks occupy dates exactly like bookings,
  // but remain availability-only records with no guest ledger or totals.
  const availabilityBookings = useMemo(
    () => mergeCalendarStays(bookings, calendarEvents, availabilityBlocks),
    [bookings, calendarEvents, availabilityBlocks]
  );

  // Modals state
  const [selectedDayBookings, setSelectedDayBookings] = useState(null); // { date, bookings }
  const [selectedBookingDetails, setSelectedBookingDetails] = useState(null);
  const [ledgerBooking, setLedgerBooking] = useState(null);
  const [editingNote, setEditingNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [blockModalOpen, setBlockModalOpen] = useState(false);
  // Prefill for the block modal — set when a dragged range in the monthly
  // grid chooses "block" instead of "book"; null means the standalone
  // header button (timeline) opened it empty.
  const [blockModalInitial, setBlockModalInitial] = useState(null);
  // The monthly grid's drag ends in a choice: { apartmentId, startDate,
  // endDate } while the "booking or block" prompt is open, else null.
  const [rangeChoice, setRangeChoice] = useState(null);

  const year = currentDate.getFullYear();
  const month = currentDate.getMonth();

  const monthNames = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

  // ---- View mode: week / half-month / month ----
  const range = useMemo(() => {
    const d = new Date(currentDate);
    const mk = (yy, mm, dd) => new Date(yy, mm, dd);
    if (viewMode === 'week') {
      const start = new Date(d); start.setDate(d.getDate() - d.getDay());
      return Array.from({ length: 7 }, (_, i) => mk(start.getFullYear(), start.getMonth(), start.getDate() + i));
    }
    if (viewMode === 'half') {
      const dim = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      const first = d.getDate() <= 15;
      const s = first ? 1 : 16, e = first ? 15 : dim;
      return Array.from({ length: e - s + 1 }, (_, i) => mk(d.getFullYear(), d.getMonth(), s + i));
    }
    // Month mode is a rolling 30-day view starting 3 days before `currentDate`,
    // NOT the calendar month 1-30. Past bookings matter far less than the near
    // future, so we anchor slightly behind today and show the next ~27 days.
    // When user navigates ← / → we shift by 30 days (see shiftRange below).
    const start = new Date(d);
    start.setDate(d.getDate() - 3);
    return Array.from({ length: 30 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  }, [currentDate, viewMode]);

  const rangeStart = range[0];
  const rangeEnd = range[range.length - 1];

  const shiftRange = (dir) => {
    const d = new Date(currentDate);
    if (layout === 'monthly') {
      // Step whole calendar months. Pin to the 1st first — `setMonth` on a
      // 31st would overflow into the next month (Jan 31 → Mar 3).
      d.setDate(1);
      d.setMonth(d.getMonth() + dir);
      setCurrentDate(d);
      return;
    }
    if (viewMode === 'week') d.setDate(d.getDate() + dir * 7);
    else if (viewMode === 'half') d.setDate(d.getDate() + dir * 15);
    else d.setDate(d.getDate() + dir * 30); // month = rolling 30-day window
    setCurrentDate(d);
  };
  const handlePrevMonth = () => shiftRange(1);   // RTL: chevron-right = forward
  const handleNextMonth = () => shiftRange(-1);
  const handleToday = () => setCurrentDate(new Date());

  // Abbreviated month names for mobile — need shorter labels to fit next to
  // navigation controls + view mode dropdown + filter button in one row.
  const monthNamesShort = ['ينا', 'فبر', 'مار', 'أبر', 'ماي', 'يون', 'يول', 'أغس', 'سبت', 'أكت', 'نوف', 'دسم'];

  // Full label — used on desktop where there's plenty of horizontal space.
  // Month mode is now rolling 30 days so it needs a range like the others.
  const rangeLabel = `${rangeStart.getDate()} ${monthNames[rangeStart.getMonth()]} – ${rangeEnd.getDate()} ${monthNames[rangeEnd.getMonth()]}`;

  // Short label — mobile only. Uses 3-letter month abbreviations.
  const rangeLabelShort = `${rangeStart.getDate()} ${monthNamesShort[rangeStart.getMonth()]} – ${rangeEnd.getDate()} ${monthNamesShort[rangeEnd.getMonth()]}`;

  // Monthly layout label — a calendar month reads better with its name than
  // as a numeric range.
  const monthYearLabel = `${monthNames[month]} ${year}`;

  // The ref mirrors the drag so the mouseup listener can read the run even
  // if the drag began and ended inside one frame.
  useEffect(() => { dragRef.current = dragSel; }, [dragSel]);

  useEffect(() => {
    if (!filterOpen) return;
    const h = (e) => { if (filterRef.current && !filterRef.current.contains(e.target)) setFilterOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [filterOpen]);

  useEffect(() => {
    const up = () => {
      const cur = dragRef.current;
      dragRef.current = null;
      setDragSel(null);
      if (!cur) return;
      const sd = range[cur.lo], ed = range[cur.hi];
      if (!sd) return;
      openBookingForm({ apartmentId: cur.aptId, startDate: fmtDate(sd), ...(cur.hi > cur.lo ? { endDate: fmtDate(ed) } : {}) });
    };
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
  }, [range]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleUnit = (id, checked) => {
    setUnitFilter(prev => {
      const base = prev.length === 0 ? apartments.map(a => a.id) : prev;
      const next = checked ? Array.from(new Set([...base, id])) : base.filter(x => x !== id);
      return next.length === apartments.length ? [] : next;
    });
  };
  const unitFilterLabel = unitFilter.length === 0 ? 'كل الوحدات' : `${unitFilter.length} وحدات`;

  const formatDateAr = (dateStr) => {
    return new Date(dateStr).toLocaleDateString('ar-EG', {
      weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
    });
  };

  const isMobileView = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(max-width: 767px)').matches;
  const skeletonUnitCol = isMobileView ? 100 : 150;
  const skeletonDays = [0, 1, 2, 3, 4, 5, 6];
  const skeletonUnitRows = [0, 1, 2, 3, 4, 5];

  const canEdit = user?.role === 'admin' || user?.permissions?.canEdit;
  const canBook = user?.role === 'admin' || user?.permissions?.canBook;
  const isAdminUser = user?.role === 'admin';
  const shortDate = (d) => new Date(d).toLocaleDateString('ar-EG', {
    day: 'numeric', month: 'short', year: 'numeric'
  });

  /* ---- The hand-made order ------------------------------------------------
     Buildings and units can be dragged into the order the desk wants. The
     order lives in localStorage, one list per tenant, and both layouts
     read it — so a unit moved in the timeline is moved in the monthly
     grid's rail as well. */
  const [order, setOrder] = useState(null);
  const orderScopeRef = useRef(null);
  const orderRef = useRef(null);

  useEffect(() => {
    const scope = orderScope(user);
    if (orderScopeRef.current === scope) return;
    orderScopeRef.current = scope;
    setOrder(loadOrder(scope));
  }, [user]);

  useEffect(() => { orderRef.current = order; }, [order]);

  // The order is written once the desk stops moving things. A drag can
  // change it a dozen times a second, and writing to storage that often
  // is what makes the page stutter under the pointer.
  useEffect(() => {
    if (!order) return;
    const timer = setTimeout(() => saveOrder(orderScopeRef.current || 'default', order), 250);
    return () => clearTimeout(timer);
  }, [order]);

  // ... and once for certain when the page goes away.
  useEffect(() => {
    const flush = () => {
      if (orderRef.current) saveOrder(orderScopeRef.current || 'default', orderRef.current);
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, []);

  const activeOrder = order || EMPTY_ORDER;

  const updateOrder = useCallback((patch) => {
    setOrder((prev) => {
      const base = prev || EMPTY_ORDER;
      return typeof patch === 'function' ? { ...base, ...patch(base) } : { ...base, ...patch };
    });
  }, []);

  // Every unit in the order the desk chose. The timeline shows exactly
  // this list — one flat table of rooms, with no building bands.
  const orderedUnits = useMemo(
    () => applyOrder(apartments, activeOrder.units, (a) => a.id),
    [apartments, activeOrder]
  );

  // Buildings, each holding its own units — the monthly grid's shape. The
  // units inside a building keep the desk's order too, so a unit moved in
  // the timeline keeps its place in the grid.
  const orderedGroups = useMemo(() => {
    const map = new Map();
    apartments.forEach((a) => {
      const key = locationKey(a);
      if (!map.has(key)) map.set(key, { key, name: key === NO_LOCATION ? 'بدون موقع' : key, units: [] });
      map.get(key).units.push(a);
    });
    const groups = Array.from(map.values()).map((g) => ({
      ...g,
      units: applyOrder(g.units, activeOrder.units, (u) => u.id),
    }));
    const rank = new Map(activeOrder.locations.map((k, i) => [k, i]));
    return groups
      .map((g, i) => ({ g, i, r: rank.has(g.key) ? rank.get(g.key) : Infinity }))
      .sort((a, b) => {
        if (a.r === b.r) {
          if (a.g.key === NO_LOCATION) return 1;
          if (b.g.key === NO_LOCATION) return -1;
          return a.i - b.i;
        }
        if (a.r === Infinity) return 1;
        if (b.r === Infinity) return -1;
        return a.r - b.r;
      })
      .map((x) => x.g);
  }, [apartments, activeOrder]);

  // The unit filter drives BOTH layouts — switching views never drops a
  // filter the user set.
  const visibleGroups = useMemo(() => {
    if (unitFilter.length === 0) return orderedGroups;
    const allowed = new Set(unitFilter);
    return orderedGroups
      .map((g) => ({ ...g, units: g.units.filter((u) => allowed.has(u.id)) }))
      .filter((g) => g.units.length > 0);
  }, [orderedGroups, unitFilter]);

  const visibleUnits = useMemo(() => {
    if (unitFilter.length === 0) return orderedUnits;
    const allowed = new Set(unitFilter);
    return orderedUnits.filter((u) => allowed.has(u.id));
  }, [orderedUnits, unitFilter]);

  /* ---- Putting the table in order ---------------------------------------- */

  // The stored list of every unit, in the desk's order.
  const storedUnitIds = useMemo(
    () => applyOrder(apartments, activeOrder.units, (a) => a.id).map((a) => a.id),
    [apartments, activeOrder]
  );

  // A move inside the flat timeline: any unit can take any place.
  const handleUnitReorder = useCallback((from, to) => {
    const visible = visibleUnits.map((u) => u.id);
    const nextList = moveWithin(storedUnitIds, visible, from, to);
    updateOrder({ units: nextList });
  }, [storedUnitIds, updateOrder, visibleUnits]);

  // The same move, made from inside one building's rail in the monthly
  // grid: there a unit can only take the place of another unit of the
  // same building.
  const handleRailReorder = useCallback((groupKey, from, to) => {
    const group = visibleGroups.find((g) => g.key === groupKey);
    if (!group) return;
    const subset = group.units.map((u) => u.id);
    const nextList = moveWithin(storedUnitIds, subset, from, to);
    updateOrder({ units: nextList });
  }, [storedUnitIds, updateOrder, visibleGroups]);

  const handleLocationReorder = useCallback((from, to) => {
    const stored = orderedGroups.map((g) => g.key);
    const next = moveWithin(stored, visibleGroups.map((g) => g.key), from, to);
    updateOrder({ locations: next });
  }, [orderedGroups, updateOrder, visibleGroups]);

  const unitIds = useMemo(() => visibleUnits.map((u) => u.id), [visibleUnits]);

  const unitDrag = useOrderDrag({
    ids: unitIds,
    disabled: !canEdit,
    animate: true,
    nameOf: (id) => apartments.find((a) => a.id === id)?.name || 'وحدة',
    onReorder: handleUnitReorder,
  });

  // The timeline's stays, in half-day geometry.
  const timelineLayout = useMemo(() => {
    const map = new Map();
    const d0 = floorDay(rangeStart);
    const dEnd = floorDay(rangeEnd);
    visibleUnits.forEach((u) => {
      const list = availabilityBookings.filter((b) => b.apartmentId === u.id);
      const { items, laneCount } = positionStays(list, d0, dEnd);
      map.set(u.id, { items, laneCount, blocked: blockedNights(list, d0, dEnd) });
    });
    return map;
  }, [availabilityBookings, rangeStart, rangeEnd, visibleUnits]);

  // A drag may only run over nights that are still free.
  const startDrag = useCallback((unit, i) => {
    const layout = timelineLayout.get(unit.id);
    if (!layout || layout.blocked.has(i)) return;
    setDragSel({ aptId: unit.id, anchor: i, lo: i, hi: i });
  }, [timelineLayout]);

  const extendDrag = useCallback((unit, i) => {
    setDragSel((prev) => {
      if (!prev || prev.aptId !== unit.id) return prev;
      const layout = timelineLayout.get(unit.id);
      const bounds = freeBounds(prev.anchor, layout?.blocked || new Set(), range.length - 1);
      const next = clampRange(prev.anchor, i, bounds);
      return { ...prev, lo: next.lo, hi: next.hi };
    });
  }, [range.length, timelineLayout]);

  // Resolve the LIVE booking from state (not the stale object captured at
  // click time) so totals/badge refresh the instant a payment is recorded.
  const detailBooking = selectedBookingDetails
    ? (bookings.find(b => b.id === selectedBookingDetails.id) || selectedBookingDetails)
    : null;
  const detailApartment = detailBooking
    ? apartments.find(a => a.id === detailBooking.apartmentId)
    : null;
  const detailTotals = detailBooking ? computeBookingTotals(detailBooking) : null;
  const waUrl = detailBooking && !detailBooking.isCalendarExternal && !detailBooking.isAvailabilityBlock ? buildWhatsAppUrl(detailBooking.phone) : '';
  const isExternalCalendarStay = !!detailBooking?.isCalendarExternal;
  const isAvailabilityBlock = !!detailBooking?.isAvailabilityBlock;

  // Turn an imported external event into a real booking: the form opens
  // prefilled (unit, dates, source, notes) and the API links the source
  // event to the new booking so the stay never appears twice.
  const convertExternalToBooking = () => {
    const stay = detailBooking;
    if (!stay?.calendarEventId) return;
    closeDetails();
    openBookingForm({
      apartmentId: stay.apartmentId,
      startDate: stay.startDate,
      endDate: stay.endDate,
      notes: stay.notes || '',
      source: stay.source,
      calendarEventId: stay.calendarEventId,
    });
  };

  const unblockDates = async () => {
    const block = detailBooking;
    if (!block?.blockId) return;
    try {
      await deleteAvailabilityBlock(block.blockId);
      closeDetails();
      toast.success('تم إلغاء الحظر وفتحت التواريخ');
    } catch (e) {
      toast.error(e?.response?.data?.message || 'تعذر إلغاء الحظر');
    }
  };

  const openDetails = (booking) => {
    setEditingNote(false);
    setNoteDraft('');
    setSelectedBookingDetails(booking);
  };
  const closeDetails = () => {
    setEditingNote(false);
    setNoteDraft('');
    setSelectedBookingDetails(null);
  };

  const startNoteEdit = () => {
    setNoteDraft(detailBooking?.notes || '');
    setEditingNote(true);
  };

  const saveNote = async () => {
    if (!detailBooking) return;
    try {
      await updateBooking({ ...detailBooking, notes: noteDraft.trim() });
      setEditingNote(false);
    } catch (e) {
      console.error(e);
    }
  };


  return (
    <div className="flex-1 min-h-0 h-full w-full bg-canvas dark:bg-surface-dark rounded-lg border border-hairline dark:border-hairline-dark overflow-hidden flex flex-col">
      <span className="sr-only" aria-live="polite">{unitDrag.liveMessage}</span>
      <div className="p-3 md:p-4 border-b border-hairline-soft dark:border-hairline-dark flex flex-col gap-2 md:flex-row md:items-center md:gap-4 bg-canvas dark:bg-surface-dark">
        {/* Cluster 1 — the layout toggle leads the bar, then identity,
            navigation, and span. Every control here is anchored to the
            start, and the label sits in a fixed-width slot, so swapping
            Timeline ↔ Monthly never shifts anything downstream. */}
        <div className="flex items-center gap-2 md:gap-4 min-w-0 flex-1 md:flex-none">
          {/* Layout toggle — first in the bar in both layouts. */}
          <SegmentedControl
            options={[
              { value: 'timeline', label: 'عرض الجدول الزمني', shortLabel: 'زمني', icon: GanttChart, controls: 'availability-panel' },
              { value: 'monthly', label: 'عرض الشبكة الشهرية', shortLabel: 'شبكة', icon: LayoutGrid, controls: 'availability-panel' },
            ]}
            value={layout}
            onChange={setLayout}
            ariaLabel="طريقة عرض جدول التوفر"
            className="shrink-0"
            itemClassName="justify-center text-2xs md:text-xs px-2 md:px-3"
          />

          <h3 className="font-semibold text-ink dark:text-white flex items-center gap-1 md:gap-2 text-xs md:text-lg tracking-tight leading-tight whitespace-nowrap min-w-0 md:w-48 lg:w-60 md:flex-none">
            <Calendar size={14} className="text-ink dark:text-white shrink-0 md:hidden" />
            <Calendar size={20} className="text-ink dark:text-white shrink-0 hidden md:block" />
            {layout === 'monthly' ? (
              <span className="truncate min-w-0">{monthYearLabel}</span>
            ) : (
              <>
                <span className="md:hidden truncate min-w-0">{rangeLabelShort}</span>
                <span className="hidden md:inline truncate min-w-0">{rangeLabel}</span>
              </>
            )}
          </h3>

          {/* Navigation. On a phone the timeline reaches other days through
              the mini calendar in the filter sheet, so the arrows only show
              there when the monthly layout needs month stepping. */}
          <div className={`${layout === 'monthly' ? 'flex' : 'hidden md:flex'} items-center space-x-reverse space-x-1 bg-canvas dark:bg-surface-dark-elevated border border-hairline dark:border-hairline-dark-soft rounded-md p-0.5 md:p-1 shrink-0`}>
            <button onClick={handleNextMonth} className="p-1 hover:bg-surface-soft dark:hover:bg-hairline-dark rounded text-muted hover:text-ink dark:hover:text-white transition-colors"><ChevronRight size={14} className="md:hidden" /><ChevronRight size={18} className="hidden md:block" /></button>
            <button onClick={handleToday} className="px-1.5 md:px-4 text-xs font-semibold text-body dark:text-body-dark hover:bg-surface-soft dark:hover:bg-hairline-dark hover:text-ink dark:hover:text-white rounded py-0.5 md:py-1 transition-colors">
              <span className="md:hidden">{layout === 'monthly' ? 'شهر' : 'اليوم'}</span>
              <span className="hidden md:inline">{layout === 'monthly' ? 'هذا الشهر' : 'اليوم'}</span>
            </button>
            <button onClick={handlePrevMonth} className="p-1 hover:bg-surface-soft dark:hover:bg-hairline-dark rounded text-muted hover:text-ink dark:hover:text-white transition-colors"><ChevronLeft size={14} className="md:hidden" /><ChevronLeft size={18} className="hidden md:block" /></button>
          </div>

          {/* Span: an inline mode switch, not a tab bar — the same grid,
              shown over a different span. The monthly layout always shows a
              whole calendar month, so it has no span to switch. */}
          {layout === 'timeline' && (
            <SegmentedControl
              options={[
                { value: 'week', label: 'أسبوع' },
                { value: 'half', label: 'نصف شهر', shortLabel: 'نصف' },
                { value: 'month', label: 'شهر' },
              ]}
              value={viewMode}
              onChange={setViewMode}
              ariaLabel="نطاق عرض التوفر"
              role="radiogroup"
              size="sm"
              className="shrink-0 flex-1 md:flex-none min-w-0"
              itemClassName="text-2xs md:text-xs px-1.5 md:px-3 flex-1 md:flex-none text-center"
            />
          )}
        </div>

        {/* Cluster 2 — the action buttons, anchored to the end of the bar.
            The block button belongs to the timeline only: in the monthly
            grid a dragged range offers "booking or block" itself. */}
        <div className="flex items-center gap-2 md:gap-4 md:flex-none md:ms-auto">
          <div className="flex items-center space-x-reverse space-x-4 shrink-0">
            {isAdminUser && layout === 'timeline' && (
              <button
                type="button"
                onClick={() => { setBlockModalInitial(null); setBlockModalOpen(true); }}
                className="btn-secondary h-8 md:h-9 px-2 md:px-3 text-xs shrink-0"
                title="حظر تواريخ"
                aria-label="حظر تواريخ"
              >
                <Ban size={14} className="md:hidden" />
                <Ban size={15} className="hidden md:block" />
                <span className="hidden md:inline">حظر تواريخ</span>
              </button>
            )}
            <div className="relative" ref={filterRef}>
              <button
                onClick={() => { setPickerMonth(new Date(currentDate)); setFilterOpen(o => !o); }}
                className={`btn-secondary h-8 md:h-9 px-2 md:px-3 text-xs shrink-0 ${filterOpen ? 'border-ink dark:border-white' : ''}`}
                aria-label={unitFilterLabel}
            >
              <Filter size={14} className="md:hidden" />
              <Filter size={15} className="hidden md:block" />
              <span className="hidden md:inline">{unitFilterLabel}</span>
            </button>

            {filterOpen && (
              <div className="absolute left-0 mt-2 w-[calc(100vw-3rem)] md:w-72 max-w-[320px] bg-canvas dark:bg-surface-dark border border-hairline dark:border-hairline-dark-soft rounded-xl shadow-soft z-50 p-4">
                {/* mini calendar — jump to date */}
                <div className="text-xs font-semibold text-muted mb-2">الانتقال إلى تاريخ</div>
                {(() => {
                  const py = pickerMonth.getFullYear(), pm = pickerMonth.getMonth();
                  const firstDow = new Date(py, pm, 1).getDay();
                  const dim = new Date(py, pm + 1, 0).getDate();
                  const todayStr = new Date().toDateString();
                  const selStr = new Date(currentDate).toDateString();
                  const cells = [];
                  for (let i = 0; i < firstDow; i++) cells.push(null);
                  for (let d = 1; d <= dim; d++) cells.push(d);
                  return (
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <button onClick={() => setPickerMonth(new Date(py, pm - 1, 1))} className="icon-action p-1"><ChevronRight size={16} /></button>
                        <span className="text-sm font-semibold text-ink dark:text-white">{monthNames[pm]} {py}</span>
                        <button onClick={() => setPickerMonth(new Date(py, pm + 1, 1))} className="icon-action p-1"><ChevronLeft size={16} /></button>
                      </div>
                      <div className="grid grid-cols-7 gap-0.5 text-center">
                        {['أ','ن','ث','ر','خ','ج','س'].map((w, i) => <div key={i} className="text-2xs text-muted-soft py-1">{w}</div>)}
                        {cells.map((d, i) => {
                          if (d === null) return <div key={`e${i}`}></div>;
                          const dt = new Date(py, pm, d);
                          const isToday = dt.toDateString() === todayStr;
                          const isSel = dt.toDateString() === selStr;
                          return (
                            <button key={i} onClick={() => { setCurrentDate(dt); setFilterOpen(false); }}
                              className={`text-xs w-8 h-8 rounded-full flex items-center justify-center transition-colors ${isSel ? 'bg-accent text-white font-semibold' : isToday ? 'text-accent font-bold' : 'text-body dark:text-body-dark hover:bg-surface-soft dark:hover:bg-surface-dark-elevated'}`}>
                              {d}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}

                {/* unit filter — MUI-style resources */}
                <div className="border-t border-hairline-soft dark:border-hairline-dark mt-3 pt-3">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-semibold text-muted">الوحدات</span>
                    {unitFilter.length > 0 && <button onClick={() => setUnitFilter([])} className="text-xs link-accent">عرض الكل</button>}
                  </div>
                  <div className="max-h-44 overflow-y-auto space-y-0.5 pl-0.5">
                    {apartments.map(a => {
                      const checked = unitFilter.length === 0 || unitFilter.includes(a.id);
                      return (
                        <label key={a.id} className="flex items-center gap-2.5 px-2 py-1.5 rounded-md hover:bg-surface-soft dark:hover:bg-surface-dark-elevated cursor-pointer">
                          <input type="checkbox" checked={checked} onChange={(e) => toggleUnit(a.id, e.target.checked)} className="w-4 h-4 accent-black rounded" />
                          <span className="text-sm text-ink dark:text-white truncate">{a.name}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
        </div>
      </div>

      {loading ? (
        layout === 'monthly' ? (
          <div className="flex-1 min-h-0 overflow-y-auto bg-canvas dark:bg-surface-dark p-3 md:p-4 pb-24 md:pb-0">
            <div className="animate-pulse space-y-5">
              {[0, 1, 2].map(g => (
                <div key={g} className="space-y-3">
                  <div className="h-10 w-48 bg-surface-strong dark:bg-hairline-dark rounded-lg"></div>
                  <div className="grid gap-3 md:gap-4 md:grid-cols-2 2xl:grid-cols-3">
                    {[0, 1, 2].map(c => (
                      <div key={c} className="rounded-lg border border-hairline-soft dark:border-hairline-dark-soft p-3 space-y-2">
                        <div className="h-4 w-28 bg-surface-strong dark:bg-hairline-dark rounded"></div>
                        {[0, 1, 2, 3, 4].map(r => (
                          <div key={r} className="h-12 bg-surface-strong/60 dark:bg-hairline-dark/50 rounded"></div>
                        ))}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : (
        <div className="flex-1 min-h-0 overflow-auto bg-canvas dark:bg-surface-dark select-none pt-2 md:pt-0 pb-24 md:pb-0">
          <div className="animate-pulse">
            <div style={{ display: 'grid', gridTemplateColumns: `${skeletonUnitCol}px repeat(7, minmax(40px, 1fr))`, minWidth: 'min-content' }}>
              <div className="h-[46px] border-b border-l border-hairline-soft dark:border-hairline-dark flex items-center justify-center">
                <div className="h-3 w-12 bg-surface-strong dark:bg-hairline-dark rounded"></div>
              </div>
              {skeletonDays.map(i => (
                <div key={`sh${i}`} className="h-[46px] border-b border-l border-hairline-soft dark:border-hairline-dark flex flex-col items-center justify-center gap-1">
                  <div className="h-6 w-6 rounded-full bg-surface-strong dark:bg-hairline-dark"></div>
                  <div className="h-2 w-5 bg-surface-strong/60 dark:bg-hairline-dark rounded"></div>
                </div>
              ))}
              {skeletonUnitRows.map(r => (
                <Fragment key={`sr${r}`}>
                  <div className="h-[46px] border-b border-l border-hairline-soft dark:border-hairline-dark flex items-center gap-2 px-3">
                    <div className="w-2.5 h-2.5 rounded-full bg-surface-strong dark:bg-hairline-dark shrink-0"></div>
                    <div className="h-3.5 w-16 bg-surface-strong dark:bg-hairline-dark rounded"></div>
                  </div>
                  {skeletonDays.map(c => (
                    <div key={`s${r}-${c}`} className="h-[46px] border-b border-l border-hairline-soft dark:border-hairline-dark"></div>
                  ))}
                </Fragment>
              ))}
            </div>
          </div>
        </div>
        )
      ) : layout === 'monthly' ? (
        <div id="availability-panel" role="tabpanel" className="flex-1 min-h-0 overflow-y-auto bg-canvas dark:bg-surface-dark select-none pt-2 md:pt-0 pb-24 md:pb-0">
          <MonthlyGridSchedule
            groups={visibleGroups}
            bookings={availabilityBookings}
            month={currentDate}
            darkMode={darkMode}
            canSeePrices={canSeePrices}
            canBook={canBook}
            canReorder={canEdit}
            onReorderUnits={handleRailReorder}
            onReorderLocations={handleLocationReorder}
            onOpenBooking={({ apartmentId, startDate, endDate }) =>
              openBookingForm({ apartmentId, startDate, ...(endDate ? { endDate } : {}) })}
            onRangeSelected={setRangeChoice}
            onOpenBookingDetails={openDetails}
          />
        </div>
      ) : (() => {
        const wd = ['أحد','إثن','ثلا','أرب','خمي','جمع','سبت'];
        const N = range.length;
        const minCol = viewMode === 'week' ? 90 : viewMode === 'half' ? 60 : 40;
        const rowH = 46;

        // Unit column narrower on mobile (108px) than desktop (172px) so
        // more date columns fit within the visible viewport before needing
        // to scroll horizontally.
        const isMobile = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(max-width: 767px)').matches;
        const unitCol = isMobile ? 108 : 172;
        const todayN = floorDay(new Date());
        const isWknd = (dt) => { const g = dt.getDay(); return g === 5 || g === 6; };
        const cellBg = (today, wknd, r) => {
          if (today) return darkMode ? 'rgb(var(--accent-rgb) / 0.13)' : 'rgb(var(--accent-rgb) / 0.06)';
          if (wknd)  return darkMode ? 'rgba(255,255,255,0.035)' : 'rgba(17,17,17,0.028)';
          if (r % 2 === 1) return darkMode ? 'rgba(255,255,255,0.018)' : 'rgba(17,17,17,0.014)';
          return undefined;
        };
        const frozenShadow = { boxShadow: '-6px 0 10px -8px rgba(0,0,0,0.12)' };

        // Two tracks per day. The seam between them is noon — the hour a
        // room changes hands. The seam is never drawn: the stays say it
        // by starting and ending in the middle of a day.
        const halfMin = Math.max(10, Math.round(minCol / 2));

        return (
          <div id="availability-panel" role="tabpanel" className="flex-1 min-h-0 overflow-auto bg-canvas dark:bg-surface-dark select-none pt-2 md:pt-0 pb-24 md:pb-0">
            <div style={{ display: 'grid', gridTemplateColumns: `${unitCol}px repeat(${N * 2}, minmax(${halfMin}px, 1fr))`, minWidth: 'min-content' }}>
              {/* corner */}
              <div className="sticky top-0 right-0 z-40 bg-canvas dark:bg-surface-dark border-b border-l border-hairline-soft dark:border-hairline-dark flex items-center justify-center text-xs font-semibold text-muted dark:text-body-dark" style={{ gridColumn: 1, gridRow: 1, height: 46, ...frozenShadow }}>
                الوحدة
              </div>
              {/* day headers */}
              {range.map((dt, i) => {
                const isToday = floorDay(dt) === todayN;
                const wknd = isWknd(dt);
                return (
                  <div key={`h${i}`} className="sticky top-0 z-30 bg-canvas dark:bg-surface-dark border-b border-l border-hairline-soft dark:border-hairline-dark flex flex-col items-center justify-center" style={{ gridColumn: `${2 + 2 * i} / span 2`, gridRow: 1, height: 46, ...(isToday ? { borderLeft: '2px solid rgb(var(--accent-rgb))' } : {}) }}>
                    <span className={`text-sm font-semibold w-6 h-6 flex items-center justify-center rounded-full ${isToday ? 'bg-accent text-white' : wknd ? 'text-muted-soft' : 'text-body dark:text-body-dark'}`}>{dt.getDate()}</span>
                    <span className="text-2xs mt-0.5 text-muted-soft">{wd[dt.getDay()]}</span>
                  </div>
                );
              })}

              {/* one row per unit — the table is flat: no buildings, no
                  bands, just the rooms in the order the desk chose. */}
              {visibleUnits.map((apt, ri) => {
                const gridRow = ri + 2;
                const layout = timelineLayout.get(apt.id);
                const laneCount = layout?.laneCount || 1;
                const barH = 32;
                const barGap = 2;
                const blockH = laneCount * barH + (laneCount - 1) * barGap;
                const unitRowH = Math.max(rowH, blockH + 14);
                const dragging = unitDrag.isMoving && unitDrag.dragId === apt.id;

                return (
                  <Fragment key={apt.id}>
                    {/* the unit's name plate */}
                    <div
                      ref={unitDrag.register(apt.id)}
                      data-ord-part={apt.id}
                      data-dragging={dragging ? 'true' : 'false'}
                      className="ord-row ord-item sticky right-0 z-20 border-b border-l border-hairline-soft dark:border-hairline-dark flex items-center gap-2 px-2"
                      style={{ gridColumn: 1, gridRow, height: unitRowH, ...frozenShadow, backgroundColor: ri % 2 === 1 ? (darkMode ? '#161514' : '#fcfcfb') : (darkMode ? '#101010' : '#ffffff') }}
                    >
                      <span className="text-sm font-semibold text-ink dark:text-white truncate">{apt.name}</span>
                      {canEdit && (
                        <OrderGrip
                          label={`إعادة ترتيب ${apt.name}`}
                          dragProps={unitDrag.gripProps(apt.id)}
                          active={unitDrag.dragId === apt.id}
                          className="mr-auto"
                        />
                      )}
                    </div>

                    {/* the days */}
                    {range.map((dt, i) => {
                      const isToday = floorDay(dt) === todayN;
                      const wknd = isWknd(dt);
                      return (
                        <div
                          key={`c${apt.id}-${i}`}
                          data-ord-part={apt.id}
                          onMouseDown={canBook ? (ev) => { ev.preventDefault(); startDrag(apt, i); } : undefined}
                          onMouseEnter={canBook ? () => extendDrag(apt, i) : undefined}
                          className={`ord-part border-b border-l border-hairline-soft dark:border-hairline-dark ${canBook ? 'cursor-pointer hover:bg-surface-soft dark:hover:bg-surface-dark-elevated/60' : ''}`}
                          style={{
                            gridColumn: `${2 + 2 * i} / span 2`,
                            gridRow,
                            height: unitRowH,
                            backgroundColor: cellBg(isToday, wknd, ri),
                            ...(isToday ? { borderLeft: '2px solid rgb(var(--accent-rgb))' } : {}),
                          }}
                          title={canBook ? 'اسحب لإنشاء حجز' : ''}
                        ></div>
                      );
                    })}

                    {/* the stay being drawn — it already has the shape it
                        will keep: it starts in the middle of the arrival
                        day and ends in the middle of the departure day. */}
                    {dragSel && dragSel.aptId === apt.id && (
                      <div
                        className="stay-preview ord-part"
                        data-ord-part={apt.id}
                        style={{
                          gridColumn: `${3 + 2 * dragSel.lo} / span ${Math.max(1, 2 * (dragSel.hi - dragSel.lo))}`,
                          gridRow,
                          alignSelf: 'start',
                          marginTop: (unitRowH - blockH) / 2,
                          height: barH,
                          zIndex: 2,
                        }}
                      ></div>
                    )}

                    {/* the stays */}
                    {(layout?.items || []).map((it) => {
                      const b = it.booking;
                      const isPending = b.status === 'pending';
                      const isCurrent = !isPending && it.startDay <= todayN && it.endDay >= todayN;
                      const isPast = !isPending && it.endDay < todayN;

                      // A stay wears the state of its stay, not the colour
                      // of its room: black for the ones still to come,
                      // grey for the ones that are over, and the accent
                      // for the room somebody is in right now.
                      const tone = stayTone({ pending: isPending, current: isCurrent, past: isPast, blocked: b.isAvailabilityBlock, darkMode });

                      const style = {
                        gridColumn: `${2 + it.from} / span ${it.to - it.from + 1}`,
                        gridRow,
                        alignSelf: 'start',
                        marginTop: (unitRowH - blockH) / 2 + it.lane * (barH + barGap),
                        height: barH,
                        zIndex: 1,
                        overflow: 'hidden',
                        // The rounded cap is the whole sign of noon: the
                        // stay begins in the middle of its first day (the
                        // afternoon half — the left one, because the table
                        // runs right to left) and ends in the middle of
                        // its last day (the morning half — the right one).
                        borderStartStartRadius: it.enters ? '999px' : 0,
                        borderEndStartRadius: it.enters ? '999px' : 0,
                        borderStartEndRadius: it.leaves ? '999px' : 0,
                        borderEndEndRadius: it.leaves ? '999px' : 0,
                        paddingInlineStart: it.enters ? '14px' : undefined,
                        paddingInlineEnd: it.leaves ? '10px' : undefined,
                        ...(isPending
                          ? {}
                          : { backgroundColor: tone.bg, color: tone.tx, border: `1px solid ${tone.bd}` }),
                        ...(b.isAvailabilityBlock ? {
                          backgroundImage: `repeating-linear-gradient(45deg, transparent, transparent 2px, ${darkMode ? 'rgba(255,255,255,0.3)' : 'rgba(0,0,0,0.25)'} 2px, ${darkMode ? 'rgba(255,255,255,0.3)' : 'rgba(0,0,0,0.25)'} 4px)`,
                          backgroundSize: '6px 6px',
                        } : {}),
                      };
                      const nights = Math.max(1, it.endDay - it.startDay);
                      const statusTxt = b.isAvailabilityBlock ? 'محظور يدوياً' : isPending ? 'طلب معلّق' : isCurrent ? 'مقيم حالياً' : isPast ? 'مغادر' : 'قادم';
                      const tip = `${apt.name} — ${b.residentName}\n${new Date(b.startDate).toLocaleDateString('ar-EG')} ← ${new Date(b.endDate).toLocaleDateString('ar-EG')} · ${nights} ليالٍ\n${canSeePrices && !b.isCalendarExternal && !b.isAvailabilityBlock ? `${b.pricePerNight} ر.س/ليلة · ` : ''}${statusTxt}`;
                      return (
                        <div
                          key={b.id}
                          data-ord-part={apt.id}
                          onClick={(ev) => { ev.stopPropagation(); openDetails(b); }}
                          onMouseDown={(ev) => ev.stopPropagation()}
                          title={tip}
                          className={`stay-pill ord-part flex items-center gap-1 pr-2.5 pl-2 text-[12px] font-semibold cursor-pointer hover:brightness-95 ${isPending ? 'bg-transparent text-muted border border-dashed border-hairline dark:text-body-dark dark:border-[#4a463f]' : ''}`}
                          style={style}
                        >
                          {isCurrent && !b.isAvailabilityBlock && <span className="w-1.5 h-1.5 rounded-full bg-white/90 shrink-0" title="مقيم حالياً"></span>}
                          <span className="stay-pill-label flex items-center gap-1 min-w-0">
                            <span className="truncate">{b.residentName}</span>
                            {isPending && <span className="text-2xs opacity-70 shrink-0">(معلّق)</span>}
                          </span>
                        </div>
                      );
                    })}
                  </Fragment>
                );
              })}
            </div>

            {visibleUnits.length === 0 && (
              <div className="text-center py-16 text-muted font-medium">لا توجد وحدات لعرضها</div>
            )}
          </div>
        );
      })()}


      {/* First Modal: List of bookings for the selected day */}
      {selectedDayBookings && !selectedBookingDetails && createPortal(
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex z-50 items-end p-0 md:items-center md:justify-center md:p-4" data-modal-active>
          <div className="bg-canvas dark:bg-surface-dark rounded-xl w-full max-w-md shadow-soft border border-hairline dark:border-hairline-dark-soft overflow-hidden flex flex-col max-h-[90vh]">
            <div className="p-5 border-b border-hairline-soft dark:border-hairline-dark flex justify-between items-center">
              <h2 className="text-xl font-semibold tracking-tight text-ink dark:text-white">حجوزات يوم {formatDateAr(selectedDayBookings.date)}</h2>
              <button onClick={() => setSelectedDayBookings(null)} className="icon-action">
                <X size={20} />
              </button>
            </div>

            <div className="p-5 overflow-y-auto flex-1">
              {selectedDayBookings.bookings.length > 0 ? (
                <div className="space-y-3">
                  {selectedDayBookings.bookings.map((booking) => {
                    const apt = apartments.find(a => a.id === booking.apartmentId);
                    return (
                      <div
                        key={booking.id}
                        onClick={() => openDetails(booking)}
                        className="bg-surface-card dark:bg-surface-dark-elevated p-4 rounded-lg cursor-pointer hover:bg-surface-strong/60 dark:hover:bg-hairline-dark transition-colors group"
                      >
                        <div className="flex justify-between items-start mb-2">
                          <span className="font-semibold text-ink dark:text-white flex items-center gap-2">
                            {apt?.name || 'وحدة غير معروفة'}
                          </span>
                          {booking.status === 'pending' ? (
                            <span className="badge-pill text-muted border border-dashed border-hairline dark:border-[#3a3a3a]">طلب معلق</span>
                          ) : canSeePrices && !booking.isCalendarExternal && !booking.isAvailabilityBlock ? (
                            <span className="badge-pill font-semibold">{booking.pricePerNight} ر.س</span>
                          ) : null}
                        </div>
                        <div className="flex items-center text-sm text-muted dark:text-body-dark">
                          <User size={14} className="ml-1" />
                          {booking.residentName}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="text-center py-10 text-muted dark:text-body-dark font-medium">لا توجد حجوزات في هذا اليوم</div>
              )}
            </div>

            {(user?.role === 'admin' || user?.permissions?.canBook) && (
              <div className="p-4 border-t border-hairline-soft dark:border-hairline-dark flex justify-between">
                <button
                  onClick={() => {
                    setSelectedDayBookings(null);
                    openBookingForm({ startDate: selectedDayBookings.date.toISOString().split('T')[0] });
                  }}
                  className="btn-primary text-sm h-9 px-4"
                >
                  <Plus size={16} />
                  <span>إضافة حجز جديد في هذا اليوم</span>
                </button>
              </div>
            )}
          </div>
        </div>
      , document.body)}

      {/* Second Modal: Specific Booking Details */}
      {detailBooking && createPortal(
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex z-50 items-end p-0 md:items-center md:justify-center md:p-4" data-modal-active dir="rtl">
          <div className="bg-canvas dark:bg-surface-dark rounded-t-2xl md:rounded-xl w-full max-w-md shadow-soft border border-hairline dark:border-hairline-dark-soft overflow-hidden flex flex-col max-h-[92vh] anim-sheet">

            {/* Header */}
            <div className="px-4 py-3 md:px-5 md:py-4 border-b border-hairline-soft dark:border-hairline-dark flex justify-between items-center shrink-0">
              <h2 className="text-base md:text-xl font-semibold tracking-tight text-ink dark:text-white">{isAvailabilityBlock ? 'حظر يدوي' : isExternalCalendarStay ? 'حجز من تقويم خارجي' : 'تفاصيل الحجز'}</h2>
              <button onClick={closeDetails} className="icon-action shrink-0" aria-label="إغلاق">
                <X size={20} />
              </button>
            </div>

            {/* Scrollable body */}
            <div className="flex-1 min-h-0 overflow-y-auto p-4 md:p-5 space-y-3 md:space-y-4">

              {/* Unit & tenant */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="p-3 bg-surface-card dark:bg-surface-dark-elevated rounded-xl">
                  <div className="text-xs text-muted dark:text-body-dark flex items-center gap-1 mb-1"><Home size={12} /> الوحدة المحجوزة</div>
                  <div className="font-semibold text-ink dark:text-white truncate">
                    {detailApartment?.name || 'غير معروف'}
                  </div>
                </div>
                <div className="p-3 bg-surface-card dark:bg-surface-dark-elevated rounded-xl">
                  <div className="text-xs text-muted dark:text-body-dark flex items-center gap-1 mb-1"><User size={12} /> {isExternalCalendarStay ? 'المصدر / الحدث' : 'اسم النزيل'}</div>
                  <div className="font-semibold text-ink dark:text-white truncate">{detailBooking.residentName}</div>
                </div>

                {/* Phone + quick comms for internal bookings; external feeds
                    expose only their source, never fabricated contact data. */}
                {(isExternalCalendarStay || isAvailabilityBlock) ? (
                  <div className="p-3 bg-surface-card dark:bg-surface-dark-elevated rounded-xl sm:col-span-2">
                    <div className="text-xs text-muted dark:text-body-dark flex items-center gap-1 mb-1"><Calendar size={12} /> {isAvailabilityBlock ? 'الحظر' : 'إدارة الحجز'}</div>
                    <div className="text-sm font-semibold text-ink dark:text-white">{detailBooking.source}</div>
                    {isAvailabilityBlock ? (
                      <p className="text-xs text-muted dark:text-body-dark mt-1">الحظر يغلق التواريخ في جدول التوفر ورابط الحجز العام وتصدير التقويم، دون إنشاء نزيل أو مبالغ. إلغاء الحظر يفتحها مرة أخرى.</p>
                    ) : (
                      <p className="text-xs text-muted dark:text-body-dark mt-1">عدّل الحجز أو ألغِه في المنصة الأصلية، ثم ستنعكس التغييرات هنا بعد المزامنة. أو حوّله إلى حجز كامل ببيانات نزيل.</p>
                    )}
                    {detailBooking.reservationUrl && (
                      <a
                        href={detailBooking.reservationUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 mt-2 text-xs font-semibold link-accent"
                        dir="ltr"
                      >
                        <ExternalLink size={13} />
                        <span className="truncate max-w-full">{detailBooking.reservationUrl}</span>
                      </a>
                    )}
                  </div>
                ) : (
                  <div className="p-3 bg-surface-card dark:bg-surface-dark-elevated rounded-xl flex items-center justify-between gap-2 sm:col-span-2">
                    <div className="min-w-0 flex items-center gap-1.5">
                      <Phone size={13} className="text-muted dark:text-body-dark shrink-0" />
                      <div className="min-w-0">
                        <div className="text-xs text-muted dark:text-body-dark">رقم التواصل</div>
                        <div className="font-semibold text-ink dark:text-white truncate" dir="ltr">{sanitizePhone(detailBooking.phone)}</div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {waUrl && (
                        <a
                          href={waUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg bg-accent-soft text-accent-strong text-xs font-semibold hover:bg-accent/15 transition-colors"
                        >
                          <MessageCircle size={14} />
                          <span>واتساب</span>
                        </a>
                      )}
                      <a
                        href={`tel:${sanitizePhone(detailBooking.phone).replace(/\s/g, '')}`}
                        className="inline-flex items-center justify-center w-9 h-9 rounded-lg bg-surface-soft dark:bg-surface-dark-elevated text-body dark:text-body-dark hover:text-ink dark:hover:text-white transition-colors"
                        aria-label="اتصال"
                      >
                        <Phone size={15} />
                      </a>
                    </div>
                  </div>
                )}
              </div>

              {/* Dates */}
              <div className="p-3 md:p-4 bg-surface-card dark:bg-surface-dark-elevated rounded-xl flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs text-muted dark:text-body-dark mb-0.5">تاريخ الوصول</div>
                  <div className="font-semibold text-sm text-ink dark:text-white whitespace-nowrap">{shortDate(detailBooking.startDate)}</div>
                </div>
                <span className="badge-pill text-2xs font-semibold shrink-0">{detailTotals.nights} ليالٍ</span>
                <div className="text-left min-w-0">
                  <div className="text-xs text-muted dark:text-body-dark mb-0.5">تاريخ المغادرة</div>
                  <div className="font-semibold text-sm text-ink dark:text-white whitespace-nowrap">{shortDate(detailBooking.endDate)}</div>
                </div>
              </div>

              {/* Financial summary */}
              {canSeePrices && !isExternalCalendarStay && !isAvailabilityBlock && (
                <div className="p-4 bg-surface-soft dark:bg-surface-dark-elevated border border-hairline dark:border-hairline-dark-soft rounded-xl space-y-2">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-sm font-bold text-ink dark:text-white flex items-center gap-1"><Receipt size={13} /> الملخّص المالي</span>
                    <PaymentStatusBadge status={detailTotals.status} />
                  </div>

                  <div className="flex justify-between items-center text-xs text-muted dark:text-body-dark">
                    <span>السعر لليلة</span>
                    <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {formatSAR(detailBooking.pricePerNight)} ر.س × {detailTotals.nights} ليالٍ
                    </span>
                  </div>
                  <div className="flex justify-between items-center text-xs text-muted dark:text-body-dark">
                    <span>إجمالي المبلغ</span>
                    <span className="font-semibold text-ink dark:text-white" style={{ fontVariantNumeric: 'tabular-nums' }}>{formatSAR(detailTotals.totalDue)} ر.س</span>
                  </div>
                  <div className="flex justify-between items-center text-xs text-muted dark:text-body-dark">
                    <span>المبلغ المدفوع</span>
                    <span className="font-semibold text-accent-strong" style={{ fontVariantNumeric: 'tabular-nums' }}>{formatSAR(detailTotals.totalReceived)} ر.س</span>
                  </div>

                  <div className="border-t border-hairline-soft dark:border-hairline-dark mt-1 pt-2 flex justify-between items-center">
                    <span className="text-sm font-bold text-ink dark:text-white">المتبقّي للإيفاء</span>
                    <span
                      className={`text-base font-bold ${detailTotals.balanceDue > 0.01 ? 'text-rose-600 dark:text-rose-400' : 'text-accent-strong'}`}
                      style={{ fontVariantNumeric: 'tabular-nums' }}
                    >
                      {formatSAR(detailTotals.balanceDue)} ر.س
                    </span>
                  </div>
                </div>
              )}

              {/* Resident note — sits directly beneath the financial summary */}
              <div className="p-4 bg-surface-soft dark:bg-surface-dark-elevated border border-hairline dark:border-hairline-dark-soft rounded-xl">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="text-xs text-muted dark:text-body-dark flex items-center gap-1">
                    <MessageSquare size={12} /> {isExternalCalendarStay ? 'وصف الحدث الخارجي' : 'ملاحظة النزيل'}
                  </span>
                  {canEdit && !isExternalCalendarStay && !isAvailabilityBlock && !editingNote && (
                    <button
                      type="button"
                      onClick={startNoteEdit}
                      className="text-xs font-semibold text-accent-strong hover:underline underline-offset-2"
                    >
                      {detailBooking.notes && detailBooking.notes.trim() !== '' ? 'تعديل' : 'إضافة ملاحظة'}
                    </button>
                  )}
                </div>
                {editingNote ? (
                  <div className="space-y-2">
                    <textarea
                      value={noteDraft}
                      onChange={(e) => setNoteDraft(e.target.value)}
                      rows={3}
                      autoFocus
                      placeholder="اكتب ملاحظة عن النزيل..."
                      className="input-field resize-none"
                    />
                    <div className="flex items-center gap-2">
                      <button type="button" onClick={saveNote} className="btn-primary h-9 px-4 text-xs">حفظ</button>
                      <button type="button" onClick={() => setEditingNote(false)} className="btn-secondary h-9 px-4 text-xs">إلغاء</button>
                    </div>
                  </div>
                ) : (
                  <div className="text-sm font-medium text-ink dark:text-white whitespace-pre-wrap">
                    {detailBooking.notes && detailBooking.notes.trim() !== ''
                      ? detailBooking.notes
                      : <span className="text-muted dark:text-body-dark">لا توجد ملاحظة</span>}
                  </div>
                )}
              </div>

              {/* Customer request */}
              {detailBooking.customerRequest && detailBooking.customerRequest.trim() !== '' && (
                <div className="bg-surface-soft dark:bg-surface-dark-elevated p-4 rounded-xl border border-hairline dark:border-hairline-dark-soft">
                  <div className="text-xs text-muted dark:text-body-dark flex items-center gap-1 mb-1"><MessageSquare size={12} /> طلب النزيل الإضافي</div>
                  <div className="text-sm font-semibold text-ink dark:text-white">{detailBooking.customerRequest}</div>
                </div>
              )}

              {detailBooking.creatorName && (
                <p className="text-xs text-center text-muted-soft dark:text-body-dark">
                  تم إضافة الحجز بواسطة: <span className="font-semibold text-ink dark:text-white">{detailBooking.creatorName}</span>
                </p>
              )}
            </div>

            {/* Actions footer — 44px tap targets, stacked on mobile */}
            <div className="p-4 border-t border-hairline-soft dark:border-hairline-dark flex flex-col sm:flex-row gap-2 shrink-0">
              {isExternalCalendarStay ? (
                <>
                  {detailBooking.reservationUrl && (
                    <a
                      href={detailBooking.reservationUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn-secondary h-11 w-full sm:flex-1 text-sm"
                    >
                      <ExternalLink size={16} />
                      <span>فتح الحجز في المنصة</span>
                    </a>
                  )}
                  {canBook && detailBooking.calendarEventId && (
                    <button onClick={convertExternalToBooking} className="btn-primary h-11 w-full sm:flex-1 text-sm">
                      <CalendarPlus size={16} />
                      <span>تحويل إلى حجز</span>
                    </button>
                  )}
                </>
              ) : isAvailabilityBlock ? (
                isAdminUser ? (
                  <button onClick={unblockDates} className="btn-primary h-11 w-full text-sm">
                    <Ban size={16} />
                    <span>إلغاء الحظر</span>
                  </button>
                ) : (
                  <p className="text-xs text-muted dark:text-body-dark text-center w-full">هذا حظر يدوي لإغلاق التواريخ؛ لا ينشئ سجل نزيل أو حسابات مالية.</p>
                )
              ) : (
                <>
                  {canSeePrices && (
                    <button
                      onClick={() => setLedgerBooking(detailBooking)}
                      className="btn-accent h-11 w-full sm:flex-1 text-sm"
                    >
                      <Wallet size={16} />
                      <span>تسجيل دفعة</span>
                    </button>
                  )}
                  {canEdit && (
                    <button
                      onClick={() => {
                        const bookingToEdit = detailBooking;
                        closeDetails();
                        openBookingForm(bookingToEdit);
                      }}
                      className="btn-primary h-11 w-full sm:w-auto px-5 text-sm"
                    >
                      تعديل الحجز
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      , document.body)}

      {/* Payment ledger — z-[80] layers above the details modal and refreshes
          its financial summary live via the state-resolved booking. */}
      {ledgerBooking && (
        <PaymentLedgerModal
          booking={bookings.find(b => b.id === ledgerBooking.id) || ledgerBooking}
          apartment={apartments.find(a => a.id === ledgerBooking.apartmentId)}
          onClose={() => setLedgerBooking(null)}
        />
      )}

      {/* Range choice — a drag in the monthly grid ends here: the same
          selected range becomes a booking or a block, the operator picks. */}
      {rangeChoice && createPortal(
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex z-50 items-end p-0 md:items-center md:justify-center md:p-4" data-modal-active dir="rtl">
          <div className="bg-canvas dark:bg-surface-dark rounded-t-2xl md:rounded-xl w-full max-w-sm shadow-soft border border-hairline dark:border-hairline-dark-soft overflow-hidden flex flex-col max-h-[92vh] anim-sheet">
            <div className="px-4 py-3 md:px-5 md:py-4 border-b border-hairline-soft dark:border-hairline-dark">
              <h2 className="text-base md:text-lg font-semibold tracking-tight text-ink dark:text-white">ماذا تريد أن تفعل بهذه التواريخ؟</h2>
              <p className="text-xs text-muted dark:text-body-dark mt-1">
                {apartments.find((a) => a.id === rangeChoice.apartmentId)?.name || 'الوحدة'} · {shortDate(rangeChoice.startDate)} ← {shortDate(rangeChoice.endDate)}
              </p>
            </div>
            <div className="p-4 space-y-2">
              <button
                type="button"
                onClick={() => {
                  const { apartmentId, startDate, endDate } = rangeChoice;
                  setRangeChoice(null);
                  openBookingForm({ apartmentId, startDate, endDate });
                }}
                className="w-full flex items-center gap-3 p-3 rounded-xl border border-hairline dark:border-hairline-dark-soft bg-surface-card dark:bg-surface-dark-elevated hover:border-ink dark:hover:border-white transition-colors text-right"
              >
                <span className="w-9 h-9 rounded-lg bg-accent-soft text-accent-strong flex items-center justify-center shrink-0"><CalendarPlus size={17} /></span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-ink dark:text-white">إنشاء حجز</span>
                  <span className="block text-2xs text-muted dark:text-body-dark">حجز نزيل في هذه الفترة</span>
                </span>
              </button>
              {isAdminUser && (
                <button
                  type="button"
                  onClick={() => {
                    setBlockModalInitial(rangeChoice);
                    setRangeChoice(null);
                    setBlockModalOpen(true);
                  }}
                  className="w-full flex items-center gap-3 p-3 rounded-xl border border-hairline dark:border-hairline-dark-soft bg-surface-card dark:bg-surface-dark-elevated hover:border-ink dark:hover:border-white transition-colors text-right"
                >
                  <span className="w-9 h-9 rounded-lg bg-accent-soft text-accent-strong flex items-center justify-center shrink-0"><Ban size={17} /></span>
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-ink dark:text-white">حظر التواريخ</span>
                    <span className="block text-2xs text-muted dark:text-body-dark">إغلاق الفترة دون نزيل أو مبالغ</span>
                  </span>
                </button>
              )}
              <button type="button" onClick={() => setRangeChoice(null)} className="btn-secondary w-full h-10 text-sm mt-1">إلغاء</button>
            </div>
          </div>
        </div>
      , document.body)}

      {blockModalOpen && (
        <BlockDatesModal
          onClose={() => setBlockModalOpen(false)}
          initialApartmentId={blockModalInitial?.apartmentId || ''}
          initialStartDate={blockModalInitial?.startDate || ''}
          initialEndDate={blockModalInitial?.endDate || ''}
        />
      )}
    </div>
  );
}
