import { GripVertical } from 'lucide-react';

/**
 * The grip that lets the desk put the table in its own order.
 *
 * It is a real button: it can be reached with a keyboard, and the arrow
 * keys move the item it belongs to. The label says what it does, because
 * an icon on its own does not.
 */
export default function OrderGrip({ label, dragProps, active = false, className = '' }) {
  return (
    <button
      type="button"
      className={`ord-grip ${className}`}
      aria-label={label}
      title={label}
      data-active={active ? 'true' : 'false'}
      {...dragProps}
    >
      <GripVertical size={14} aria-hidden="true" />
    </button>
  );
}
