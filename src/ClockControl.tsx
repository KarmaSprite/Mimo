import { useSurface } from './useSurface';
import { TimeDigits } from './TimeDigits';
import { Choice } from './Choice';
import { Bell, ChevronDown, Pause, Play, Plus, SlidersHorizontal, Square, Timer } from 'lucide-react';
import { useEffect, useState } from 'react';
import { clockDuration, useClock, useDayItems } from './clock';
import { localDay, localTime, ScheduleDialog } from './ScheduleEditor';

type Clock = ReturnType<typeof useClock>;

export function ClockButton({ clock, onOpen, icon = 'timer', compact = false }: { clock: Clock; onOpen: () => void; compact?: boolean; icon?: 'timer' | 'tomato' }) {
  const count = clock.state?.reminders.length ?? 0;
  const focus = clock.state?.focus;
  const direct = compact && clock.state && !count && !focus?.finished && !clock.error;
  const label = direct
    ? !focus ? '开始 25 分钟专注' : focus.running ? '暂停专注' : '继续专注'
    : '番茄钟和提醒' + (count ? '，' + count + ' 条待处理' : '');
  function activate() {
    if (!direct) return onOpen();
    if (!focus) void clock.request({ action: 'start', minutes: 25 });
    else void clock.request({ action: focus.running ? 'pause' : 'resume' });
  }
  return <button type="button" className="button subtle clock-button" aria-label={label} title={label}
    aria-haspopup={direct ? undefined : 'dialog'} onKeyDown={(e) => {
      if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault();
    }} disabled={compact && clock.busy} onClick={activate}>
    {direct && focus ? (focus.running ? <Pause aria-hidden="true" size={15} /> : <Play aria-hidden="true" size={15} />)
      : focus && !focus.running && !focus.finished ? <Pause size={18} />
      : icon === 'tomato' ? <svg aria-hidden="true" viewBox="0 0 26 26" width="21" height="21" fill="none"
        stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M9.2 6.6C4.8 6.9 2 10 2 14.5 2 20.4 7 24 13 24s11-3.6 11-9.5c0-4.5-3-7.6-7.1-7.9" />
        <path d="M12.8 6C12.6 4 12 2.6 10.6 1.8m2.2 4.3c1.5-2.3 3.5-2.9 6-2.5L16 7.1l2.7 1.6-4.3-.1L13 11l-1.3-2.8-4.3.4 2.1-2.3-2.1-2.5c2.6.1 4 1 5.4 2.3Z" />
      </svg> : <Timer size={19} />}
    <span>{focus?.finished ? '已到时' : <TimeDigits value={clock.countdown} />}</span>
    {count > 0 && <b>{count}</b>}
  </button>;
}

function Dial({ value, progress }: { value: string; progress?: number }) {
  return <div className="focus-dial">
    <svg aria-hidden="true" viewBox="0 0 112 112" fill="none" strokeWidth="4">
      <circle cx="56" cy="56" r="53" stroke="var(--rule)" />
      {progress !== undefined && <circle cx="56" cy="56" r="53" stroke="var(--success)" strokeLinecap="round"
        transform="rotate(-90 56 56)" pathLength="1" strokeDasharray="1" strokeDashoffset={1 - progress} />}
    </svg>
    <strong data-long={value.length > 5 || undefined} role={progress === undefined ? undefined : 'timer'}
      aria-label={progress === undefined ? undefined : '专注剩余时间'}><TimeDigits value={value} /></strong>
  </div>;
}

export function ClockPanel({ clock, stamp, onClose }: { clock: Clock; stamp: number; onClose: () => void }) {
  const { state, countdown, busy, error, request } = clock;
  const [minutes, setMinutes] = useState('25');
  const [task, setTask] = useState(state?.focus?.taskId ?? '');
  const [expanded, setExpanded] = useState(false);
  const fields = useSurface(expanded ? true : null);
  const day = localDay();
  const schedule = useDayItems(expanded || task ? day : '', stamp);
  const options = schedule.items.filter((item) => !item.done);
  const selected = options.find((item) => item.id === task);
  const focus = state?.focus;
  const active = focus && !focus.finished;
  const focusId = focus ? focus.taskId ?? 'free' : null;
  useEffect(() => {
    setExpanded(false);
    setTask(focusId && focusId !== 'free' ? focusId : '');
  }, [focusId]);
  const missed = state?.reminders.filter((item) => item.missed).length ?? 0;
  const validDuration = /^\d+$/.test(minutes) && Number.isInteger(+minutes) && +minutes >= 1 && +minutes <= 1440;
  const canStart = !busy && validDuration && (!task || selected) && (!active || (focus.taskId ?? '') !== task);

  return <ScheduleDialog title="专注" busy={busy} onClose={onClose} dismissOutside>
    {error && <p role="alert" className="error-text">{error} <button type="button" className="button subtle" onClick={() => void request()}>刷新</button></p>}
    {!state && !error && <p role="status">正在同步…</p>}
    {state && <div className="clock-panel">
      {!focus && <div className="clock-face">
        <Dial value={validDuration ? clockDuration(+minutes * 60000) : '–:––'} />
        <span>{selected?.title || '自由专注'}</span>
      </div>}
      {focus && <section aria-label="本次专注" className="clock-session">
        <p>{focus.title || (focus.taskId ? '已隐藏' : '自由专注')}</p>
        <Dial value={countdown} progress={clock.progress} />
        <p>{focus.finished ? '本轮已结束' : focus.running ? '专注中' : '已暂停'} · 已专注 {clock.elapsed}</p>
        <div className="clock-actions">
          {active && <button type="button" className="button primary" data-initial-focus disabled={busy} onClick={() => void request({ action: focus.running ? 'pause' : 'resume' })}>
            {focus.running ? <><Pause size={15} />暂停</> : <><Play size={15} />继续</>}
          </button>}
          <button type="button" className="button subtle" disabled={busy} onClick={() => void request({ action: 'extend', minutes: 5 })}><Plus size={15} />加时 5 分钟</button>
          <button type="button" className="button subtle" disabled={busy} onClick={() => void request({ action: 'stop' })}><Square size={13} />{focus.finished ? '收好记录' : '结束'}</button>
        </div>
      </section>}
      <form className="clock-setup" noValidate onSubmit={(event) => {
        event.preventDefault();
        if (canStart && (!active || expanded)) void request({ action: 'start', minutes: +minutes, ...(selected ? { taskId: selected.id } : {}) });
      }}>
        {fields.shown && <div className="clock-disclosure" inert={!expanded} data-folded={!expanded || undefined}>
          <div><div className="clock-fields">
          <label>关联事项
            <Choice aria-label="关联事项" value={selected?.id ?? ''} onChange={(event) => setTask(event.target.value)} disabled={busy || schedule.loading}>
              <option value="">自由专注</option>
              {options.map((item) => <option key={item.id} value={item.id}>{item.startMs !== null ? localTime(item.startMs) + ' ' : ''}{item.title}</option>)}
            </Choice>
          </label>
          <label>时长（分钟）
            <input type="text" inputMode="numeric" aria-label="专注分钟数" maxLength={4} value={minutes}
              aria-invalid={!validDuration} required disabled={busy || !expanded} onChange={(event) => setMinutes(event.target.value.trim())} />
          </label>
          {!validDuration && <p role="alert">请输入 1 到 1440 的整数。</p>}
          {active && <p>切换事项会结束本轮，保留已专注的时间。</p>}
          </div></div>
        </div>}
        {(!focus || expanded) && <button type="submit" className="button primary start-focus" data-initial-focus disabled={!canStart}>
          <Play size={15} fill="currentColor" />{active ? '切换专注' : '开始专注'}
        </button>}
        <button type="button" aria-expanded={expanded} className="button subtle clock-config" disabled={busy}
          onClick={() => {
            if (expanded && !validDuration) setMinutes('25');
            setExpanded(!expanded);
          }}>
          <SlidersHorizontal size={15} />{expanded ? '收起选项' : active ? '切换事项' : '时长与事项'}<ChevronDown size={14} />
        </button>
      </form>
      {schedule.failed && <p>暂时无法读取今日事项。<button type="button" className="button subtle" onClick={schedule.refresh}>重新读取</button></p>}
      {task && !selected && !schedule.loading && <p role="alert">事项已变更。<button className="button subtle" onClick={() => setTask('')}>取消关联</button></p>}
      {focus?.finished && <p>已记录用时。完成待办时，请在列表里勾选。</p>}
      {state.reminders.length > 0 && <section className="clock-reminders" aria-label="提醒中心">
        <h3><Bell size={16} />提醒{missed > 0 && <span>错过 {missed} 条</span>}</h3>
        {state.reminders.map((item) => <article key={item.id}>
          <div><strong>{item.title}</strong><p>{item.missed ? '已错过 · ' : ''}{localDay(item.dueMs) !== day && localDay(item.dueMs) + ' '}{localTime(item.dueMs)}</p></div>
          <button type="button" className="button subtle" disabled={busy} onClick={() => void request({ action: 'snooze', id: item.id, minutes: 5 })}>延后 5 分钟</button>
          <button type="button" className="button subtle" disabled={busy} onClick={() => void request({ action: 'dismiss', id: item.id })}>知道了</button>
        </article>)}
      </section>}
    </div>}
  </ScheduleDialog>;
}

export function MainClock({ stamp }: { stamp: number }) {
  const clock = useClock(stamp);
  const [open, setOpen] = useState(false);
  return <>
    <ClockButton icon="tomato" clock={clock} onOpen={() => setOpen(true)} />
    {open && <ClockPanel clock={clock} stamp={stamp} onClose={() => setOpen(false)} />}
  </>;
}
