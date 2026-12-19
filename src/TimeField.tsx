import { useSurface } from './useSurface';
import { Clock3 } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';

type Props = {
  value: string;
  onChange: (value: string) => void;
  'aria-label'?: string;
  required?: boolean;
  disabled?: boolean;
};

const pad = (n: number) => String(n).padStart(2, '0');
const pattern = '([01][0-9]|2[0-3]):[0-5][0-9]';
const valid = new RegExp('^' + pattern + '$');
const units = ['小时', '分钟'];

function position(field: HTMLInputElement, panel: HTMLDivElement) {
  const box = field.getBoundingClientRect();
  const actions = field.form?.querySelector('.schedule-dialog-actions')?.getBoundingClientRect();
  const footer = actions && actions.top - box.bottom >= 154 ? actions.top : window.innerHeight;
  const below = Math.min(window.innerHeight, footer) - box.bottom - 14;
  const above = box.top - 14;
  const flip = below < 140 && above > below;
  // Reserve the two headers and padding, then fit three to five whole rows.
  const rows = Math.floor(((flip ? above : below) - 44) / 32);
  const height = Math.min(window.innerHeight - 16, 44 + Math.min(5, Math.max(2, rows)) * 32);
  const left = Math.max(8, Math.min(box.left, window.innerWidth - panel.offsetWidth - 8));
  const top = Math.max(8, Math.min(window.innerHeight - height - 8, flip ? box.top - height - 6 : box.bottom + 6));
  panel.style.transformOrigin = Math.min(panel.offsetWidth, Math.max(0, box.left + box.width / 2 - left)) + 'px ' + (flip ? 'bottom' : 'top');
  Object.assign(panel.style, { left: left + 'px', top: top + 'px', height: height + 'px' });
}

export function TimeField({ value, onChange, ...props }: Props) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ host: HTMLElement; original: string } | null>(null);
  const { shown, surface, dismissNow } = useSurface(menu, !props.disabled);
  const [column, setColumn] = useState(0);
  const [partial, setPartial] = useState('');
  const clock = valid.test(value) ? value : '00:00';
  const parts = clock.split(':').map(Number);
  const close = () => setMenu(null);

  function show() {
    const field = input.current;
    if (!field || field.matches(':disabled')) return;
    field.select();
    setColumn(0);
    setMenu({ host: field.closest('dialog') ?? document.body, original: value });
  }

  function write(next: string) {
    setPartial(valid.test(next) ? '' : next);
    onChange(valid.test(next) ? next : '');
  }

  function choose(index: number, number: number, finish = false) {
    write(index === 0 ? pad(number) + ':' + pad(parts[1]) : pad(parts[0]) + ':' + pad(number));
    if (finish) {
      close();
      input.current?.focus({ preventScroll: true });
    }
  }

  function handleKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const key = event.key;
    if (!menu) {
      if (key === 'ArrowDown' || key === 'ArrowUp') {
        event.preventDefault();
        show();
      }
      return;
    }
    if (key === 'Tab') { close(); return; }
    if (!['Escape', 'Enter', 'ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (key === 'Escape') { write(menu.original); close(); return; }
    if (key === 'Enter') { if (!event.repeat) { write(clock); close(); } return; }
    if (key === 'ArrowLeft' || key === 'ArrowRight') { setColumn(Number(key === 'ArrowRight')); return; }
    const count = column ? 60 : 24;
    const next = (parts[column] + (key === 'ArrowUp' ? -1 : 1) + count) % count;
    choose(column, key === 'Home' ? 0 : key === 'End' ? count - 1 : next);
  }

  useEffect(() => {
    if (!menu) return;
    function outside(event: Event) {
      if (event.target !== input.current && !popup.current?.contains(event.target as Node)) close();
    }
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('scroll', outside, true);
    function discard() { dismissNow(); close(); }
    function visibility() { if (document.hidden) discard(); }
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('blur', discard);
    menu.host.addEventListener('close', discard);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('scroll', outside, true);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('blur', discard);
      menu.host.removeEventListener('close', discard);
    };
  }, [menu, dismissNow]);

  useLayoutEffect(() => {
    const panel = popup.current;
    const field = input.current;
    if (!menu || !panel || !field) return;
    if (panel.showPopover && !panel.matches(':popover-open')) panel.showPopover();
    const align = () => position(field, panel);
    align();
    window.addEventListener('resize', align);
    return () => window.removeEventListener('resize', align);
  }, [menu]);

  useLayoutEffect(() => {
    if (!menu) return;
    popup.current?.querySelectorAll<HTMLElement>('[aria-selected=true]').forEach((row) => {
      const list = row.parentElement!;
      list.scrollTop = row.offsetTop - (list.clientHeight - row.offsetHeight) / 2;
    });
  }, [menu, clock]);

  return <span className="time-field">
    <input {...props} ref={input} type="text" role="combobox" aria-haspopup="listbox"
      aria-expanded={!!menu} aria-controls={menu ? id : undefined}
      aria-activedescendant={menu ? [id, column, parts[column]].join('-') : undefined}
      inputMode="numeric" spellCheck={false} autoComplete="off" placeholder="--:--" maxLength={5}
      pattern={pattern} value={value || partial} onKeyDown={handleKey}
      onClick={() => menu ? close() : show()}
      onBlur={() => {
        close();
        if (/^\d{3}$/.test(partial)) write('0' + partial[0] + ':' + partial.slice(1));
      }}
      onChange={(event) => {
        close();
        const text = event.target.value.replace('：', ':');
        write(text.replace(/^(\d{2})(\d{2})$/, '$1:$2').replace(/^(\d):(\d{2})$/, '0$1:$2'));
      }} />
    <Clock3 aria-hidden="true" size={15} />
    {shown && createPortal(<div {...surface} ref={popup} popover="manual" role="listbox" className="time-picker"
      id={id} aria-label="选择时间" aria-multiselectable="true"
      onPointerDown={(event) => event.preventDefault()}
      onClick={(event) => { event.preventDefault(); event.stopPropagation(); }}>
      {units.map((unit, index) => <div key={unit} role="group" aria-label={unit} data-active={column === index}>
        <div className="time-unit">{unit}</div>
        <div className="time-values" role="presentation">
          {Array.from({ length: index ? 60 : 24 }, (_, number) =>
            <div key={number} id={[id, index, number].join('-')} role="option"
              aria-label={pad(number) + (index ? '分' : '时')} aria-selected={number === parts[index]}
              onClick={() => {
                choose(index, number, index === 1);
                if (index === 0) setColumn(1);
              }}>{pad(number)}</div>)}
        </div>
      </div>)}
    </div>, shown.host)}
  </span>;
}
