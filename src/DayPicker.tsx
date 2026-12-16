import { useSurface } from './useSurface';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { dayLabel, firstScheduleDay, lastScheduleDay, localDay, shiftDay, validDayInput } from './dates';

const weekdays = Array.from('一二三四五六日');
const within = (day: string) => day < firstScheduleDay ? firstScheduleDay : day > lastScheduleDay ? lastScheduleDay : day;

function moveMonth(day: string, delta: number) {
  const [year, month, date] = day.split('-').map(Number);
  const end = new Date(Date.UTC(year, month + delta, 0));
  end.setUTCDate(Math.min(date, end.getUTCDate()));
  return within(end.toISOString().slice(0, 10));
}

interface FieldProps {
  label: string;
  value: string;
  required?: boolean;
  min?: string;
  disabled?: boolean;
  monday?: boolean;
  onChange: (value: string) => void;
}

export function DateField({ label, value, min = firstScheduleDay, required, disabled, monday, onChange }: FieldProps) {
  const valid = value ? validDayInput(value, min) && (!monday || new Date(value).getUTCDay() === 1) : !required;
  const input = useRef<HTMLInputElement>(null);
  const hint = monday ? '请选择第一教学周的周一' : '请填写有效日期，格式为年-月-日';
  useLayoutEffect(() => { input.current?.setCustomValidity(valid ? '' : hint); }, [valid, hint]);
  return <span className="date-field">
    <input ref={input} type="text" aria-label={label} required={required} min={min} max={lastScheduleDay}
      aria-invalid={!valid} disabled={disabled} value={value} maxLength={10} autoComplete="off" spellCheck={false}
      placeholder="年-月-日" title={valid ? '可输入 20261215' : hint}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.altKey && e.key === 'ArrowDown') {
          e.preventDefault();
          e.currentTarget.parentElement?.querySelector('button')?.click();
        }
      }}
      onChange={(e) => {
        const raw = e.currentTarget.value.replaceAll('/', '-');
        onChange(raw.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3'));
      }} />
    <DayPicker day={value} today={localDay()} min={min} disabled={!!disabled} onChange={onChange}
      field={label} monday={monday} />
  </span>;
}

export function DayPicker({ day, today, disabled, onChange, field, min = firstScheduleDay, monday }: {
  day: string; today: string; disabled: boolean; onChange: (day: string) => void;
  field?: string; min?: string; monday?: boolean;
}) {
  const root = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const initial = validDayInput(day, min) ? day : today < min ? min : today;
  const selectable = (value: string) => validDayInput(value, min) && (!monday || new Date(value).getUTCDay() === 1);
  function anchor(value: string) {
    const date = value < min ? min : within(value);
    if (!monday) return date;
    const start = shiftDay(date, -((new Date(date).getUTCDay() + 6) % 7));
    return start < min ? shiftDay(start, 7) : start;
  }
  const [cursor, setCursor] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const open = cursor !== null && !disabled;
  const [date, weekday] = dayLabel(initial).split('星期');
  const { shown, surface, dismissNow } = useSurface(open ? cursor : null, !disabled);
  const month = (shown ?? initial).slice(0, 7);
  const first = month + '-01';
  const offset = (new Date(first).getUTCDay() + 6) % 7;
  const grid = useRef<HTMLDivElement>(null);
  const focusDay = useRef(false);

  useEffect(() => {
    if (!open) return;
    function outside(event: Event) {
      if (root.current?.contains(event.target as Node) || panel.current?.contains(event.target as Node)) return;
      setCursor(null);
    }
    function close() { dismissNow(); setCursor(null); }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('scroll', outside, true);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('scroll', outside, true);
      window.removeEventListener('blur', close);
    };
  }, [open, dismissNow]);

  useLayoutEffect(() => {
    const popup = panel.current;
    const button = trigger.current;
    if (!field || !open || !popup || !button) return;
    if (popup.showPopover && !popup.matches(':popover-open')) popup.showPopover();
    const align = () => {
      const rect = button.getBoundingClientRect();
      const below = rect.bottom + 6;
      const above = rect.top - popup.offsetHeight - 6;
      const fitsBelow = below + popup.offsetHeight <= innerHeight - 6;
      const beside = !fitsBelow && above < 6;
      const fieldBox = button.closest('.date-field')?.getBoundingClientRect() ?? rect;
      const right = fieldBox.right + 8;
      const left = fieldBox.left - popup.offsetWidth - 8;
      const x = beside && right + popup.offsetWidth <= innerWidth - 6 ? right :
        beside && left >= 6 ? left : rect.right - popup.offsetWidth;
      const y = fitsBelow ? below : above >= 6 ? above : rect.top - popup.offsetHeight / 2;
      popup.style.top = Math.max(6, Math.min(innerHeight - popup.offsetHeight - 6, y)) + 'px';
      popup.style.left = Math.max(6, Math.min(x, innerWidth - popup.offsetWidth - 6)) + 'px';
    };
    align();
    const dialog = button.closest('dialog');
    dialog?.addEventListener('animationend', align);
    window.addEventListener('resize', align);
    return () => {
      dialog?.removeEventListener('animationend', align);
      window.removeEventListener('resize', align);
    };
  }, [open, field]);

  useLayoutEffect(() => {
    if (open && focusDay.current) {
      grid.current?.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus({ preventScroll: true });
      focusDay.current = false;
    }
  }, [open, cursor]);

  function move(next: string, focus = true) {
    focusDay.current = focus;
    setCursor(anchor(next));
    setTyped('');
  }
  function page(delta: number, focus = true) {
    if (!cursor) return;
    const next = moveMonth(cursor, delta);
    const aligned = anchor(next);
    move(monday && aligned.slice(0, 7) < next.slice(0, 7) ? shiftDay(aligned, 7) : aligned, focus);
  }
  function finish(next?: string) {
    if (next && !selectable(next)) return;
    setCursor(null);
    trigger.current?.focus({ preventScroll: true });
    if (next) onChange(next);
  }
  function navigate(event: KeyboardEvent) {
    if (!cursor || event.nativeEvent.isComposing) return;
    const step: Record<string, number> = { ArrowLeft: monday ? -7 : -1, ArrowRight: monday ? 7 : 1, ArrowUp: -7, ArrowDown: 7 };
    if (event.key in step) move(shiftDay(cursor, step[event.key]));
    else if (event.key === 'PageUp' || event.key === 'PageDown') {
      page((event.shiftKey ? 12 : 1) * (event.key === 'PageUp' ? -1 : 1));
    } else return;
    event.preventDefault();
  }

  const calendar = shown && <section {...surface} ref={panel} className={'day-calendar' + (field ? ' date-popup' : '')}
      popover={field ? 'manual' : undefined} role="dialog" aria-label={monday ? '选择第一周周一' : '选择日期'}
      onClick={(event) => { event.preventDefault(); event.stopPropagation(); }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement && !event.nativeEvent.isComposing) {
          event.preventDefault();
          finish(typed || shown);
        }
      }}>
      <header>
        <strong aria-live="polite">{month.slice(0, 4)}年{Number(month.slice(5))}月</strong>
        <button type="button" className="icon-button" aria-label="上个月" disabled={first <= min}
          onClick={() => page(-1, false)}><ChevronLeft size={17} /></button>
        <button type="button" className="icon-button" aria-label="下个月" disabled={month === lastScheduleDay.slice(0, 7)}
          onClick={() => page(1, false)}><ChevronRight size={17} /></button>
      </header>
      <div className="day-grid" ref={grid} onKeyDown={navigate}>
        {weekdays.map((label) => <small key={label}>{label}</small>)}
        {Array.from({ length: 42 }, (_, i) => {
          const value = shiftDay(first, i - offset);
          return <button type="button" key={value} aria-label={value} tabIndex={cursor === value ? 0 : -1}
            disabled={!selectable(value)} aria-pressed={value === day} aria-current={value === today ? 'date' : undefined}
            data-outside={!value.startsWith(month)} onClick={() => finish(value)}>{Number(value.slice(-2))}</button>;
        })}
      </div>
      <div className="day-jump">
        <input aria-label="跳转日期" aria-invalid={!!typed && !selectable(typed)} type="text" maxLength={10}
          placeholder={shown} autoComplete="off" value={typed} onChange={(event) => setTyped(event.target.value)} />
        <button type="button" className="button subtle" onClick={() => finish(typed || shown)} disabled={!!typed && !selectable(typed)}>跳转</button>
        <button type="button" className="button subtle" onClick={() => finish(anchor(today))}>{monday ? '本周一' : '回到今天'}</button>
      </div>
    </section>;

  return <span ref={root} className={field ? 'date-anchor' : 'day-anchor'} onKeyDown={(event) => {
    if (open && event.key === 'Escape' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      event.stopPropagation();
      finish();
    }
  }}>
    <button type="button" className={field ? 'date-toggle' : 'day-picker'} ref={trigger}
      aria-label={field ? '选择' + field : '选择日期，' + dayLabel(initial)}
      aria-haspopup="dialog" aria-expanded={open} value={day} disabled={disabled}
      onClick={() => open ? finish() : move(initial)}>
      {field ? <CalendarDays size={16} aria-hidden="true" /> : <>{date}<small>周{weekday}</small></>}
    </button>
    {field && calendar ? createPortal(calendar, trigger.current?.closest('dialog') ?? document.body) : calendar}
  </span>;
}
