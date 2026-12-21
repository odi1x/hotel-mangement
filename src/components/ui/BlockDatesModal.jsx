import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Ban, Loader2, X } from 'lucide-react';
import { useData } from '../../context/DataContext';
import toast from 'react-hot-toast';

/**
 * Manual availability block — closes a date range on one unit everywhere
 * (both availability layouts, the public booking link, and the exported
 * iCal feed) without creating a guest, a price, or a payment.
 */
export default function BlockDatesModal({ onClose, initialApartmentId = '', initialStartDate = '', initialEndDate = '' }) {
  const { apartments, addAvailabilityBlock } = useData();
  const [apartmentId, setApartmentId] = useState(initialApartmentId);
  const [startDate, setStartDate] = useState(initialStartDate);
  const [endDate, setEndDate] = useState(initialEndDate);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (!apartmentId) { setError('يرجى اختيار الوحدة'); return; }
    if (!startDate || !endDate) { setError('يرجى تحديد تاريخي بداية الحظر ونهايته'); return; }
    if (endDate <= startDate) { setError('تاريخ نهاية الحظر يجب أن يكون بعد تاريخ بدايته'); return; }
    if (submitting) return;
    setSubmitting(true);
    try {
      await addAvailabilityBlock({ apartmentId, startDate, endDate, reason: reason.trim() });
      toast.success('تم حظر التواريخ؛ ستظهر مغلقة في الجداول والتصدير');
      onClose();
    } catch (err) {
      setError(err.response?.data?.message || 'تعذر إنشاء الحظر');
    } finally {
      setSubmitting(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-50 flex items-end p-0 md:items-center md:justify-center md:p-4" data-modal-active dir="rtl">
      <div className="bg-canvas dark:bg-surface-dark rounded-t-2xl md:rounded-xl shadow-soft border border-hairline dark:border-hairline-dark-soft w-full max-w-md flex flex-col max-h-[92vh] overflow-hidden anim-sheet">
        <div className="sheet-handle shrink-0 md:hidden" />
        <div className="p-4 md:p-5 border-b border-hairline-soft dark:border-hairline-dark flex justify-between items-center shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-accent-soft text-accent-strong flex items-center justify-center"><Ban size={19} /></div>
            <div>
              <h2 className="text-lg font-semibold tracking-tight text-ink dark:text-white leading-none mb-1">حظر تواريخ</h2>
              <p className="text-xs text-muted dark:text-body-dark">إغلاق فترة دون إنشاء نزيل أو مبالغ.</p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="icon-action" aria-label="إغلاق"><X size={20} /></button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 md:p-5 space-y-4 overflow-y-auto min-h-0">
          {error && (
            <div className="bg-surface-card dark:bg-surface-dark-elevated text-ink dark:text-white p-3 rounded-md text-sm font-medium border border-hairline dark:border-hairline-dark-soft">
              {error}
            </div>
          )}

          <div>
            <label className="block text-2xs font-semibold text-muted dark:text-body-dark uppercase tracking-wide mb-1.5">الوحدة</label>
            <select required className="input-field" value={apartmentId} onChange={(e) => setApartmentId(e.target.value)}>
              <option value="" disabled>اختر الوحدة</option>
              {apartments.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-2xs font-semibold text-muted dark:text-body-dark uppercase tracking-wide mb-1.5">من تاريخ</label>
              <input required type="date" className="input-field" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            </div>
            <div>
              <label className="block text-2xs font-semibold text-muted dark:text-body-dark uppercase tracking-wide mb-1.5">إلى تاريخ</label>
              <input required type="date" className="input-field" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
            </div>
          </div>

          <div>
            <label className="block text-2xs font-semibold text-muted dark:text-body-dark uppercase tracking-wide mb-1.5">السبب (اختياري)</label>
            <input className="input-field" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="صيانة، استخدام المالك..." />
          </div>

          <div className="flex gap-2 pt-1">
            <button type="submit" disabled={submitting} className="btn-primary h-11 flex-1 text-sm">
              {submitting ? <Loader2 size={16} className="animate-spin" /> : <Ban size={16} />}
              <span>حظر التواريخ</span>
            </button>
            <button type="button" onClick={onClose} className="btn-secondary h-11 px-5 text-sm">إلغاء</button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
}