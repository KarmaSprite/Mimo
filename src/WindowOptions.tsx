import { useSurface } from './useSurface';
import { Ellipsis } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

interface WindowOptionsProps {
  children: ReactNode;
  label?: string;
  icon?: ReactNode;
  className?: string;
}

export function WindowOptions({ children, icon, label = '更多窗口操作', className = 'window-options' }: WindowOptionsProps) {
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const id = useId();
  const { shown, surface, dismissNow } = useSurface(open ? true : null);
  useEffect(() => {
    const root = menu.current;
    if (!root) return;
    function close() {
      setOpen(false);
    }
    function outside(event: PointerEvent) {
      if (!root?.contains(event.target as Node)) close();
    }
    document.addEventListener('pointerdown', outside);
    function blur() { dismissNow(); close(); }
    window.addEventListener('blur', blur);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('blur', blur);
    };
  }, [dismissNow]);
  return <div ref={menu} className={className} data-open={open}
    onBlur={(event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}
    onKeyDown={(event) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (!open) {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          setOpen(true);
          requestAnimationFrame(() => {
            const buttons = menu.current?.querySelectorAll<HTMLButtonElement>('button:enabled:not(.menu-toggle)');
            if (menu.current?.dataset.open === 'true' && buttons?.length) buttons[event.key === 'ArrowUp' ? buttons.length - 1 : 0].focus();
          });
        }
        return;
      }
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
          .filter((item) => item !== trigger.current && item.getClientRects().length);
        if (!buttons.length) return;
        const current = buttons.indexOf(event.target as HTMLButtonElement);
        const index = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
          event.key === 'ArrowDown' ? current + 1 : (current < 0 ? 0 : current) - 1;
        buttons[(index + buttons.length) % buttons.length].focus();
        event.preventDefault();
        return;
      }
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    }}>
    <button type="button" ref={trigger} title={label} aria-label={label} className="icon-button menu-toggle"
      aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>{icon ?? <Ellipsis size={19} />}</button>
    <div {...surface} id={id} hidden={!shown} onClick={(event) => {
      if ((event.target as Element).closest('button')) {
        setOpen(false);
        trigger.current?.focus({ preventScroll: true });
      }
    }}>{children}</div>
  </div>;
}
