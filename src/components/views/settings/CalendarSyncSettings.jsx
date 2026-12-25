import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import {
  AlertTriangle, CalendarDays, Check, Copy, Edit3, ExternalLink,
  Link2, Loader2, Plus, RefreshCw, ShieldCheck, Trash2, X,
} from 'lucide-react';
import { useData } from '../../../context/DataContext';

const EMPTY_FORM = { platform: '', importUrl: '' };

function formatDate(value) {
  if (!value) return '—';
  return new Date(value).toLocaleDateString('ar-EG', { day: 'numeric', month: 'short', year: 'numeric' });
}

function formatDateTime(value) {
  if (!value) return 'لم تتم بعد';
  return new Date(value).toLocaleString('ar-EG', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

function platformDomain(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return 'رابط محفوظ'; }
}

export default function CalendarSyncSettings() {
  const { apartments, bookings, fetchCalendarEvents } = useData();
  const [selectedId, setSelectedId] = useState('');
  const [connections, setConnections] = useState([]);
  const [conflicts, setConflicts] = useState([]);
  const [events, setEvents] = useState([]);
  const [exportTokens, setExportTokens] = useState({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [form, setForm] = useState(EMPTY_FORM);
  const [adding, setAdding] = useState(false);
  const [syncingId, setSyncingId] = useState(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [editForm, setEditForm] = useState(EMPTY_FORM);
  const [editBusy, setEditBusy] = useState(false);
  // Per-conflict choice of the manual booking that matches the imported event.
  const [linkChoice, setLinkChoice] = useState({});
  const [linkingId, setLinkingId] = useState(null);

  const tabsRef = useRef(null);
  const suppressClickRef = useRef(false);

  // Desktop: wheel → horizontal scroll (native non-passive listener so
  // preventDefault works despite React's passive root wheel handler).
  // Mouse drag-to-scroll with click suppression as the engine-independent
  // fallback (works across Blink/WebKit/Firefox scrollLeft sign differences).
  // Touch is left to the browser's native scrolling of the overflow-x row —
  // driving scrollLeft from pointer events too would fight it.
  // The deps include the loading/error flags: the tab row is not mounted
  // while they render, so the ref is null on the first effect run.
  useEffect(() => {
    const el = tabsRef.current;
    if (!el) return;

    let startX = 0;
    let startScroll = 0;
    let isDragging = false;

    const onWheel = (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };

    const onPointerDown = (e) => {
      if (e.pointerType !== 'mouse') return;
      isDragging = true;
      suppressClickRef.current = false;
      startX = e.clientX;
      startScroll = el.scrollLeft;
      el.style.cursor = 'grabbing';
    };

    const onPointerMove = (e) => {
      if (!isDragging) return;
      suppressClickRef.current = true;
      el.scrollLeft = startScroll - (e.clientX - startX);
    };

    const onPointerUp = () => {
      isDragging = false;
      el.style.cursor = '';
    };

    const onClickCapture = (e) => {
      if (suppressClickRef.current) {
        suppressClickRef.current = false;
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('pointerdown', onPointerDown);
    el.addEventListener('click', onClickCapture, true);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);

    return () => {
      el.removeEventListener('wheel', onWheel, { passive: false });
      el.removeEventListener('pointerdown', onPointerDown);
      el.removeEventListener('click', onClickCapture, true);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, [loading, loadError]);

  const apartmentId = selectedId || apartments[0]?.id || '';
  const apartment = apartments.find((item) => item.id === apartmentId);
  const apartmentConnections = useMemo(
    () => connections.filter((item) => item.apartmentId === apartmentId),
    [connections, apartmentId]
  );
  const apartmentConflicts = conflicts.filter((item) => item.apartmentId === apartmentId);
  const apartmentBookings = useMemo(
    () => bookings.filter((item) => item.apartmentId === apartmentId && !['cancelled', 'checked_out_early'].includes(item.status)),
    [bookings, apartmentId]
  );
  const apartmentEvents = events
    .filter((item) => item.apartmentId === apartmentId)
    .sort((a, b) => new Date(a.startDate) - new Date(b.startDate));
  const token = exportTokens[apartmentId];
  const exportUrl = token && typeof window !== 'undefined'
    ? `${window.location.origin}/api/apartments?action=calendar-export&token=${encodeURIComponent(token)}`
    : '';

  const load = useCallback(async () => {
    setLoadError('');
    try {
      const response = await axios.get('/api/apartments?action=calendar');
      setConnections(response.data.connections || []);
      setConflicts(response.data.conflicts || []);
      setEvents(response.data.events || []);
      setExportTokens(response.data.exportTokens || {});
    } catch (error) {
      setLoadError(error?.response?.data?.message || 'تعذر تحميل إعدادات المزامنة');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(load, 0);
    return () => clearTimeout(timer);
  }, [load]);

  const copyText = async (value, success = 'تم نسخ الرابط') => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(success);
    } catch {
      toast.error('تعذر النسخ؛ حدّد الرابط وانسخه يدوياً');
    }
  };

  const runSync = async (id) => {
    setSyncingId(id);
    try {
      const response = await axios.post('/api/apartments?action=calendar', { action: 'sync', id });
      const result = response.data.result || {};
      toast.success(`تمت المزامنة: ${result.created || 0} جديد، ${result.updated || 0} تعديل، ${result.cancelled || 0} إلغاء`);
      if ((result.conflicts || 0) > 0) toast.error(`تم العثور على ${result.conflicts} تعارض؛ التواريخ بقيت مغلقة للمراجعة`);
      await fetchCalendarEvents({ force: true });
      await load();
    } catch (error) {
      toast.error(error?.response?.data?.error || error?.response?.data?.message || 'فشلت المزامنة؛ لم تتغير الأحداث الحالية');
      await load();
    } finally {
      setSyncingId(null);
    }
  };

  const addConnection = async (event) => {
    event.preventDefault();
    if (!form.platform.trim() || !form.importUrl.trim()) return toast.error('أدخل اسم المنصة ورابط التقويم');
    setAdding(true);
    try {
      const response = await axios.post('/api/apartments?action=calendar', {
        apartmentId,
        platform: form.platform.trim(),
        importUrl: form.importUrl.trim(),
        enabled: true,
      });
      setForm(EMPTY_FORM);
      toast.success('تم حفظ الاتصال؛ بدأت المزامنة الأولى');
      await load();
      await runSync(response.data.id);
    } catch (error) {
      toast.error(error?.response?.data?.message || 'تعذر إضافة الاتصال');
    } finally {
      setAdding(false);
    }
  };

  const toggleConnection = async (connection) => {
    try {
      await axios.put('/api/apartments?action=calendar', { id: connection.id, enabled: !connection.enabled });
      toast.success(connection.enabled ? 'توقفت التحديثات؛ الأحداث الحالية بقيت محفوظة' : 'تم تفعيل الاتصال');
      await load();
    } catch (error) {
      toast.error(error?.response?.data?.message || 'تعذر تحديث الاتصال');
    }
  };

  const deleteConnection = async (connection) => {
    const message = `حذف اتصال ${connection.platform} سيحذف أيضاً الأحداث المستوردة منه لهذه الوحدة، وقد يفتح تواريخها. هل تريد المتابعة؟`;
    if (!window.confirm(message)) return;
    try {
      await axios.delete('/api/apartments?action=calendar', { params: { id: connection.id } });
      toast.success('تم حذف الاتصال وأحداثه');
      await fetchCalendarEvents({ force: true });
      await load();
    } catch (error) {
      toast.error(error?.response?.data?.message || 'تعذر حذف الاتصال');
    }
  };

  const startEdit = (connection) => {
    setEditingId(connection.id);
    setEditForm({ platform: connection.platform, importUrl: connection.importUrl });
  };

  const saveEdit = async (event) => {
    event.preventDefault();
    setEditBusy(true);
    try {
      await axios.put('/api/apartments?action=calendar', { id: editingId, ...editForm });
      setEditingId(null);
      toast.success('تم حفظ الاتصال؛ شغّل المزامنة للتحقق من الرابط');
      await load();
    } catch (error) {
      toast.error(error?.response?.data?.message || 'تعذر حفظ الاتصال');
    } finally {
      setEditBusy(false);
    }
  };

  const getExportToken = async (rotate = false) => {
    if (rotate && !window.confirm('إنشاء رابط جديد سيوقف الرابط القديم. حدّث الاشتراك في كل المنصات بعد نسخه. هل تريد المتابعة؟')) return null;
    setExportBusy(true);
    try {
      const response = await axios.post('/api/apartments?action=calendar', { action: 'export-token', apartmentId, rotate });
      setExportTokens((previous) => ({ ...previous, [apartmentId]: response.data.token }));
      return response.data.token;
    } catch (error) {
      toast.error(error?.response?.data?.message || 'تعذر إنشاء رابط التصدير');
      return null;
    } finally {
      setExportBusy(false);
    }
  };

  const copyExportUrl = async () => {
    let currentToken = token;
    if (!currentToken) currentToken = await getExportToken(false);
    if (!currentToken) return;
    const url = `${window.location.origin}/api/apartments?action=calendar-export&token=${encodeURIComponent(currentToken)}`;
    await copyText(url, 'تم نسخ رابط تقويم الوحدة');
  };

  const acknowledgeConflict = async (conflictId) => {
    try {
      await axios.post('/api/apartments?action=calendar', { action: 'resolve-conflict', conflictId });
      setConflicts((previous) => previous.filter((item) => item.id !== conflictId));
      toast.success('تمت المراجعة؛ لم تتغير أي تواريخ');
    } catch (error) {
      toast.error(error?.response?.data?.message || 'تعذر حفظ المراجعة');
    }
  };

  // "This imported event is the same stay as that booking" — the link is
  // stored on the event, so the duplicate disappears from the grids, the
  // export feed, and future conflict detection. Nothing is deleted.
  const matchEvent = async (conflict, bookingId) => {
    if (!bookingId) return toast.error('اختر الحجز المطابق أولاً');
    setLinkingId(conflict.id);
    try {
      await axios.post('/api/apartments?action=calendar', { action: 'match-event', eventId: conflict.event?.id, bookingId });
      setConflicts((previous) => previous.filter((item) => item.id !== conflict.id));
      setLinkChoice((previous) => {
        const next = { ...previous };
        delete next[conflict.id];
        return next;
      });
      toast.success('تم ربط الحدث بالحجز؛ لن يظهر مرتين بعد المزامنة');
      await fetchCalendarEvents({ force: true });
      await load();
    } catch (error) {
      toast.error(error?.response?.data?.message || 'تعذر ربط الحدث بالحجز');
    } finally {
      setLinkingId(null);
    }
  };

  const unmatchEvent = async (event) => {
    try {
      await axios.post('/api/apartments?action=calendar', { action: 'match-event', eventId: event.id, bookingId: null });
      toast.success('تم فك الربط؛ سيظهر الحدث مجدداً في جدول التوفر');
      await fetchCalendarEvents({ force: true });
      await load();
    } catch (error) {
      toast.error(error?.response?.data?.message || 'تعذر فك الربط');
    }
  };

  const conflictBookingOptions = (conflict) => {
    if (apartmentBookings.some((item) => item.id === conflict.blockerId)) return apartmentBookings;
    return [
      { id: conflict.blockerId, residentName: 'الحجز المتعارض', startDate: conflict.startDate, endDate: conflict.endDate },
      ...apartmentBookings,
    ];
  };

  if (loading) {
    return <div className="h-40 flex items-center justify-center text-muted"><Loader2 className="animate-spin" size={22} /></div>;
  }
  if (loadError) {
    return <div className="card-surface p-5 text-sm text-rose-600">{loadError}</div>;
  }

  return (
    <div className="space-y-5 pb-8">
      <div className="rounded-lg border border-hairline dark:border-hairline-dark bg-surface-card dark:bg-surface-dark-elevated p-4 md:p-5">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-lg bg-accent-soft text-accent-strong flex items-center justify-center shrink-0"><CalendarDays size={20} /></div>
          <div>
            <h2 className="font-semibold text-ink dark:text-white">تقويم مركزي لكل وحدة</h2>
            <p className="text-xs md:text-sm text-muted dark:text-body-dark mt-1 leading-relaxed">استقبل الحجوزات من كل منصة، ثم أرسل تقويماً موحداً يغلق التواريخ في بقية المنصات. الأحداث الخارجية لا تنشئ نزلاء أو إيرادات أو مدفوعات.</p>
          </div>
        </div>
        <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-2 text-xs text-body dark:text-body-dark">
          <div className="rounded-md bg-canvas dark:bg-surface-dark p-3"><strong className="block mb-1">١ · أزل الربط المتقاطع</strong>لا تربط المنصات ببعضها مباشرة؛ اربط كل منصة بهذا النظام فقط.</div>
          <div className="rounded-md bg-canvas dark:bg-surface-dark p-3"><strong className="block mb-1">٢ · أضف روابط المنصات</strong>انسخ رابط تصدير iCal من كل منصة وأضفه إلى الوحدة الصحيحة هنا.</div>
          <div className="rounded-md bg-canvas dark:bg-surface-dark p-3"><strong className="block mb-1">٣ · اشترك في رابطنا</strong>ضع رابط تصدير الوحدة في استيراد/اشتراك التقويم داخل كل منصة.</div>
        </div>
      </div>

      <div
        ref={tabsRef}
        className={`flex gap-2 overflow-x-auto pb-1 ${typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches ? 'scrollbar-none' : ''}`}
        role="tablist"
        aria-label="وحدات مزامنة التقويم"
      >
        {apartments.map((item) => {
          const count = connections.filter((connection) => connection.apartmentId === item.id).length;
          const active = item.id === apartmentId;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => { setSelectedId(item.id); setEditingId(null); }}
              className={`shrink-0 h-10 px-4 rounded-full border text-sm font-semibold transition-colors ${active ? 'bg-ink text-canvas border-ink dark:bg-white dark:text-surface-dark dark:border-white' : 'bg-canvas dark:bg-surface-dark border-hairline dark:border-hairline-dark text-muted hover:text-ink dark:hover:text-white'}`}
            >
              {item.name}{count > 0 ? ` · ${count}` : ''}
            </button>
          );
        })}
      </div>

      {apartment && (
        <>
          <section className="rounded-lg border border-hairline dark:border-hairline-dark bg-canvas dark:bg-surface-dark p-4 md:p-5">
            <div className="flex items-start justify-between gap-3 mb-3">
              <div>
                <h3 className="font-semibold text-ink dark:text-white flex items-center gap-2"><ExternalLink size={17} /> رابط تصدير {apartment.name}</h3>
                <p className="text-xs text-muted dark:text-body-dark mt-1">رابط واحد تضعه في جميع المنصات. يحتوي على التواريخ المشغولة فقط، بلا أسماء نزلاء أو مبالغ.</p>
              </div>
              <ShieldCheck size={19} className="text-accent-strong shrink-0" />
            </div>
            <div className="flex flex-col md:flex-row gap-2">
              <input readOnly dir="ltr" value={exportUrl} onFocus={(event) => event.target.select()} placeholder="أنشئ الرابط الخاص أولاً" className="input-field flex-1 text-xs" />
              <button type="button" onClick={copyExportUrl} disabled={exportBusy} className="btn-primary h-11 px-4 shrink-0">
                {exportBusy ? <Loader2 size={16} className="animate-spin" /> : <Copy size={16} />}
                {token ? 'نسخ الرابط' : 'إنشاء ونسخ الرابط'}
              </button>
              {token && <button type="button" onClick={() => getExportToken(true)} disabled={exportBusy} className="btn-secondary h-11 px-4 shrink-0"><RefreshCw size={15} /> رابط جديد</button>}
            </div>
            <a href={exportUrl || undefined} target="_blank" rel="noopener noreferrer" className={`inline-flex items-center gap-1 text-xs mt-2 ${exportUrl ? 'link-accent' : 'text-muted pointer-events-none'}`}><Link2 size={12} /> معاينة ملف iCal</a>
          </section>

          <section className="rounded-lg border border-hairline dark:border-hairline-dark bg-canvas dark:bg-surface-dark p-4 md:p-5">
            <h3 className="font-semibold text-ink dark:text-white mb-1">المنصات المتصلة بـ {apartment.name}</h3>
            <p className="text-xs text-muted dark:text-body-dark mb-4">تعطيل الاتصال يوقف التحديثات ويحتفظ بالأحداث الحالية. حذفه يحذف أحداثه المستوردة.</p>

            <form onSubmit={addConnection} className="grid grid-cols-1 md:grid-cols-[160px_minmax(0,1fr)_auto] gap-2 mb-5">
              <input list="calendar-platforms" value={form.platform} onChange={(event) => setForm({ ...form, platform: event.target.value })} className="input-field" placeholder="المنصة" aria-label="اسم المنصة" />
              <datalist id="calendar-platforms"><option value="Airbnb" /><option value="Booking.com" /><option value="Vrbo" /><option value="Agoda" /><option value="Expedia" /><option value="Gathern" /></datalist>
              <input type="url" dir="ltr" value={form.importUrl} onChange={(event) => setForm({ ...form, importUrl: event.target.value })} className="input-field text-xs" placeholder="https://.../calendar.ics" aria-label="رابط iCal من المنصة" required />
              <button type="submit" disabled={adding || syncingId !== null} className="btn-primary h-11 px-4">
                {adding ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />} إضافة ومزامنة
              </button>
            </form>

            <div className="space-y-3">
              {apartmentConnections.map((connection) => (
                <div key={connection.id} className="rounded-lg border border-hairline dark:border-hairline-dark-soft bg-surface-card dark:bg-surface-dark-elevated p-3 md:p-4">
                  {editingId === connection.id ? (
                    <form onSubmit={saveEdit} className="space-y-2">
                      <input value={editForm.platform} onChange={(event) => setEditForm({ ...editForm, platform: event.target.value })} className="input-field" aria-label="اسم المنصة" />
                      <input type="url" dir="ltr" value={editForm.importUrl} onChange={(event) => setEditForm({ ...editForm, importUrl: event.target.value })} className="input-field text-xs" aria-label="رابط التقويم" required />
                      <div className="flex gap-2"><button type="submit" disabled={editBusy} className="btn-primary h-9 px-4 text-xs">{editBusy ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} حفظ</button><button type="button" onClick={() => setEditingId(null)} className="btn-secondary h-9 px-4 text-xs"><X size={14} /> إلغاء</button></div>
                    </form>
                  ) : (
                    <>
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className={`w-2 h-2 rounded-full ${connection.lastError ? 'bg-rose-500' : connection.enabled ? 'bg-accent' : 'bg-muted-soft'}`} />
                            <span className="font-semibold text-ink dark:text-white">{connection.platform}</span>
                            <span className="text-2xs text-muted">{platformDomain(connection.importUrl)}</span>
                            {!connection.enabled && <span className="badge-pill text-2xs text-muted">متوقف</span>}
                          </div>
                          <p className="text-xs text-muted dark:text-body-dark mt-1">آخر نجاح: {formatDateTime(connection.lastSuccessAt)} · {connection._count?.events || 0} حدث مسجل</p>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button type="button" onClick={() => runSync(connection.id)} disabled={!connection.enabled || syncingId !== null} className="icon-action" title="مزامنة الآن" aria-label={`مزامنة ${connection.platform} الآن`}><RefreshCw size={16} className={syncingId === connection.id ? 'animate-spin' : ''} /></button>
                          <button type="button" onClick={() => startEdit(connection)} className="icon-action" title="تعديل الرابط" aria-label={`تعديل ${connection.platform}`}><Edit3 size={15} /></button>
                          <button type="button" onClick={() => deleteConnection(connection)} className="icon-action text-rose-600" title="حذف الاتصال" aria-label={`حذف ${connection.platform}`}><Trash2 size={15} /></button>
                        </div>
                      </div>
                      {connection.lastError && <p className="mt-2 text-xs text-rose-600 dark:text-rose-400 leading-relaxed">{connection.lastError} — لم تُلغَ أي تواريخ بسبب هذا الخطأ.</p>}
                      <div className="mt-3 flex items-center justify-between gap-3">
                        {connection.lastResult ? <span className="text-2xs text-muted">آخر نتيجة: {connection.lastResult.created || 0} جديد · {connection.lastResult.updated || 0} تعديل · {connection.lastResult.cancelled || 0} إلغاء · {connection.lastResult.skipped || 0} متجاهل</span> : <span className="text-2xs text-muted">لم تكتمل مزامنة بعد</span>}
                        <button type="button" onClick={() => toggleConnection(connection)} className="text-xs font-semibold link-accent shrink-0">{connection.enabled ? 'إيقاف التحديثات' : 'تفعيل'}</button>
                      </div>
                    </>
                  )}
                </div>
              ))}
              {apartmentConnections.length === 0 && <div className="rounded-lg border border-dashed border-hairline dark:border-hairline-dark p-6 text-center text-sm text-muted">لا توجد منصات مضافة لهذه الوحدة بعد.</div>}
            </div>
          </section>

          {apartmentConflicts.length > 0 && (
            <section className="rounded-lg border border-rose-200 dark:border-rose-900/50 bg-rose-50/50 dark:bg-rose-950/10 p-4 md:p-5">
              <h3 className="font-semibold text-ink dark:text-white flex items-center gap-2"><AlertTriangle size={18} className="text-rose-600" /> تعارضات تحتاج مراجعة ({apartmentConflicts.length})</h3>
              <p className="text-xs text-muted dark:text-body-dark mt-1 mb-4">لم نختر حجزاً على حساب آخر؛ التواريخ ما زالت مغلقة. راجعها في المنصات الأصلية ثم أكّد المراجعة.</p>
              <div className="space-y-2">
                {apartmentConflicts.map((conflict) => (
                  <div key={conflict.id} className="rounded-md bg-canvas dark:bg-surface-dark border border-hairline dark:border-hairline-dark p-3 flex flex-col md:flex-row md:items-center gap-3">
                    <div className="flex-1 min-w-0"><p className="text-sm font-semibold text-ink dark:text-white">{conflict.connection.platform} · {conflict.event.summary || 'حجز خارجي'}</p><p className="text-xs text-muted mt-1">{conflict.message}</p><p className="text-2xs text-muted mt-1">{formatDate(conflict.startDate)} — {formatDate(conflict.endDate)}</p></div>
                    <div className="flex items-center gap-2 shrink-0 flex-wrap">
                      {conflict.blockerType === 'booking' && (
                        <>
                          <select
                            className="input-field h-9 text-xs w-64"
                            value={linkChoice[conflict.id] || conflict.blockerId}
                            onChange={(event) => setLinkChoice((previous) => ({ ...previous, [conflict.id]: event.target.value }))}
                            aria-label="اختر الحجز اليدوي المطابق للحدث المستورد"
                          >
                            {conflictBookingOptions(conflict).map((item) => (
                              <option key={item.id} value={item.id}>{item.residentName} · {formatDate(item.startDate)} ← {formatDate(item.endDate)}</option>
                            ))}
                          </select>
                          <button type="button" onClick={() => matchEvent(conflict, linkChoice[conflict.id] || conflict.blockerId)} disabled={linkingId === conflict.id} className="btn-primary h-9 px-3 text-xs shrink-0">
                            {linkingId === conflict.id ? <Loader2 size={14} className="animate-spin" /> : <Link2 size={14} />}
                            <span>نفس الحجز — اربط</span>
                          </button>
                        </>
                      )}
                      <button type="button" onClick={() => acknowledgeConflict(conflict.id)} className="btn-secondary h-9 px-3 text-xs shrink-0"><Check size={14} /> تمت المراجعة</button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="rounded-lg border border-hairline dark:border-hairline-dark bg-canvas dark:bg-surface-dark p-4 md:p-5">
            <h3 className="font-semibold text-ink dark:text-white mb-3">الأحداث الخارجية الظاهرة في جدول التوفر ({apartmentEvents.length})</h3>
            {apartmentEvents.length > 0 ? (
              <div className="space-y-2">
                {apartmentEvents.slice(0, 12).map((event) => (
                  <div key={event.id} className="flex items-center justify-between gap-3 rounded-md bg-surface-card dark:bg-surface-dark-elevated px-3 py-2">
                    <div className="min-w-0"><p className="text-sm font-semibold text-ink dark:text-white truncate">{event.platform}: {event.summary || 'حجز خارجي'}</p><p className="text-2xs text-muted mt-0.5">{formatDate(event.startDate)} ← {formatDate(event.endDate)}</p></div>
                    {event.matchedBookingId ? (
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="badge-pill text-2xs text-accent-strong">مرتبط بحجز</span>
                        <button type="button" onClick={() => unmatchEvent(event)} className="text-2xs font-semibold link-accent">فك الربط</button>
                      </div>
                    ) : (
                      <span className="badge-pill text-2xs text-muted shrink-0">تواريخ فقط</span>
                    )}
                  </div>
                ))}
                {apartmentEvents.length > 12 && <p className="text-xs text-muted text-center">و{apartmentEvents.length - 12} أحداث أخرى ظاهرة في جدول التوفر</p>}
              </div>
            ) : <p className="text-sm text-muted">ستظهر الأحداث هنا بعد أول مزامنة ناجحة.</p>}
          </section>

          <p className="text-xs text-muted dark:text-body-dark leading-relaxed px-1">المزامنة التلقائية تعمل وفق جدول الخادم (الإعداد المقترح: كل ١٥ دقيقة)، لكن كل منصة تقرأ رابطنا وفق جدولها الخاص وقد تتأخر أكثر. «مزامنة الآن» تحدث الاستيراد من المنصة فقط؛ لا تجبر المنصة على قراءة رابطنا فوراً.</p>
        </>
      )}
    </div>
  );
}
