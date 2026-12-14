import { Ellipsis } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';

interface WindowOptionsProps {
  children: ReactNode;
  label?: string;
  className?: string;
}

export function WindowOptions({ children, label = '更多窗口操作', className = 'window-options' }: WindowOptionsProps) {
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const root = menu.current;
    if (!root) return;
    function close() {
      if (root) root.open = false;
    }
    function outside(event: PointerEvent) {
      if (!root?.contains(event.target as Node)) close();
    }
    document.addEventListener('pointerdown', outside);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('blur', close);
    };
  }, []);
  return <details ref={menu} className={className}
    onBlur={(event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
    }}
    onKeyDown={(event) => {
      if (event.key !== 'Escape' || !event.currentTarget.open) return;
      event.stopPropagation();
      event.preventDefault();
      event.currentTarget.open = false;
      event.currentTarget.querySelector('summary')?.focus();
    }}>
    <summary title={label} aria-label={label} className="icon-button"><Ellipsis size={19} /></summary>
    <div onClick={(event) => {
      if ((event.target as Element).closest('button') && menu.current) menu.current.open = false;
    }}>{children}</div>
  </details>;
}
