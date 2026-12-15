import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { dayLabel, firstScheduleDay, lastScheduleDay, shiftDay } from './ScheduleEditor';
import { isValidDay } from './timeIntent';

const weekdays = Array.from('一二三四五六日');
const within = (day: string) => day < firstScheduleDay ? firstScheduleDay : day > lastScheduleDay ? lastScheduleDay : day;

function moveMonth(day: string, delta: number) {
  const [year, month, date] = day.split('-').map(Number);
  const end = new Date(Date.UTC(year, month + delta, 0));
  end.setUTCDate(Math.min(date, end.getUTCDate()));
  return within(end.toISOString().slice(0, 10));
}

export function DayPicker({ day, today, disabled, onChange }: {
  day: string; today: string; disabled: boolean; onChange: (day: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const open = cursor !== null && !disabled;
  const [date, weekday] = dayLabel(day).split('星期');
  const month = (cursor ?? day).slice(0, 7);
  const first = month + '-01';
  const offset = (new Date(first).getUTCDay() + 6) % 7;
  const grid = useRef<HTMLDivElement>(null);
  const focusDay = useRef(false);

  useEffect(() => {
    if (!open) return;
    function outside(event: Event) {
      if (!root.current?.contains(event.target as Node)) setCursor(null);
    }
    function close() { setCursor(null); }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      window.removeEventListener('blur', close);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (open && focusDay.current) {
      grid.current?.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus({ preventScroll: true });
      focusDay.current = false;
    }
  }, [open, cursor]);

  function move(next: string, focus = true) {
    focusDay.current = focus;
    setCursor(within(next));
    setTyped('');
  }
  function finish(next?: string) {
    if (next && !isValidDay(next)) return;
    setCursor(null);
    trigger.current?.focus({ preventScroll: true });
    if (next) onChange(next);
  }
  function navigate(event: KeyboardEvent) {
    if (!cursor) return;
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (event.key in step) move(shiftDay(cursor, step[event.key]));
    else if (event.key === 'PageUp' || event.key === 'PageDown') {
      move(moveMonth(cursor, (event.shiftKey ? 12 : 1) * (event.key === 'PageUp' ? -1 : 1)));
    } else return;
    event.preventDefault();
  }

  return <div ref={root} className="day-anchor" onKeyDown={(event) => {
    if (open && event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      finish();
    }
  }}>
    <button type="button" className="day-picker" ref={trigger} aria-label={'选择日期，' + dayLabel(day)}
      aria-haspopup="dialog" aria-expanded={open} value={day} disabled={disabled}
      onClick={() => open ? finish() : move(day)}>
      {date}<small>周{weekday}</small>
    </button>
    {open && <section className="day-calendar" role="dialog" aria-label="选择日期">
      <header>
        <strong aria-live="polite">{month.slice(0, 4)}年{Number(month.slice(5))}月</strong>
        <button type="button" className="icon-button" aria-label="上个月" disabled={first <= firstScheduleDay}
          onClick={() => move(moveMonth(cursor, -1), false)}><ChevronLeft size={17} /></button>
        <button type="button" className="icon-button" aria-label="下个月" disabled={month === lastScheduleDay.slice(0, 7)}
          onClick={() => move(moveMonth(cursor, 1), false)}><ChevronRight size={17} /></button>
      </header>
      <div className="day-grid" ref={grid} onKeyDown={navigate}>
        {weekdays.map((label) => <small key={label}>{label}</small>)}
        {Array.from({ length: 42 }, (_, i) => {
          const value = shiftDay(first, i - offset);
          return <button type="button" key={value} aria-label={value} tabIndex={cursor === value ? 0 : -1}
            disabled={within(value) !== value} aria-pressed={value === day} aria-current={value === today ? 'date' : undefined}
            data-outside={!value.startsWith(month)} onClick={() => finish(value)}>{Number(value.slice(-2))}</button>;
        })}
      </div>
      <form onSubmit={(event) => { event.preventDefault(); finish(typed || cursor); }}>
        <input aria-label="跳转日期" aria-invalid={!!typed && !isValidDay(typed)} type="text" maxLength={10}
          placeholder={cursor} autoComplete="off" value={typed} onChange={(event) => setTyped(event.target.value)} />
        <button type="submit" className="button subtle" disabled={!!typed && !isValidDay(typed)}>跳转</button>
        <button type="button" className="button subtle" onClick={() => finish(today)}>回到今天</button>
      </form>
    </section>}
  </div>;
}
