import { Bell, Pause, Play, Plus, Square, Timer } from 'lucide-react';
import { useState } from 'react';
import { useClock, useDayItems } from './clock';
import { localDay, localTime, ScheduleDialog } from './ScheduleEditor';

type Clock = ReturnType<typeof useClock>;

export function ClockButton({ clock, onOpen, icon = 'timer', compact = false }: { clock: Clock; onOpen: () => void; compact?: boolean; icon?: 'timer' | 'tomato' | 'play' }) {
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
    disabled={compact && clock.busy} onClick={activate}>
    {focus && !focus.running && !focus.finished ? <Pause size={18} />
      : icon === 'tomato' ? <svg aria-hidden="true" viewBox="0 0 26 26" width="21" height="21" fill="none"
        stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M9.2 6.6C4.8 6.9 2 10 2 14.5 2 20.4 7 24 13 24s11-3.6 11-9.5c0-4.5-3-7.6-7.1-7.9" />
        <path d="M12.8 6C12.6 4 12 2.6 10.6 1.8m2.2 4.3c1.5-2.3 3.5-2.9 6-2.5L16 7.1l2.7 1.6-4.3-.1L13 11l-1.3-2.8-4.3.4 2.1-2.3-2.1-2.5c2.6.1 4 1 5.4 2.3Z" />
      </svg> : focus || icon === 'timer' ? <Timer size={19} /> : <Play className="clock-ready" size={18} />}
    <span>{focus?.finished ? '已到时' : clock.countdown}</span>
    {count > 0 && <b>{count}</b>}
  </button>;
}

export function ClockPanel({ clock, stamp, onClose }: { clock: Clock; stamp: number; onClose: () => void }) {
  const { state, countdown, busy, error, request } = clock;
  const [minutes, setMinutes] = useState('25');
  const [task, setTask] = useState(state?.focus?.taskId ?? '');
  const day = localDay();
  const schedule = useDayItems(day, stamp);
  const options = schedule.items.filter((item) => !item.done);
  const selected = options.find((item) => item.id === task);
  const focus = state?.focus;
  const active = focus && !focus.finished;
  const missed = state?.reminders.filter((item) => item.missed).length ?? 0;
  const validDuration = Number.isInteger(+minutes) && +minutes >= 1 && +minutes <= 1440;
  const canStart = !busy && validDuration && (!task || selected) && (!active || (focus.taskId ?? '') !== task);

  return <ScheduleDialog title="番茄钟和提醒" busy={busy} onClose={onClose}>
    {error && <p role="alert" className="error-text">{error} <button type="button" className="button subtle" onClick={() => void request()}>刷新</button></p>}
    {!state && !error && <p role="status">正在同步…</p>}
    {state && <div className="clock-panel">
      {focus && <section aria-label="本次专注" className="clock-session">
        <p>{focus.title || (focus.taskId ? '已隐藏' : '自由专注')}</p>
        <strong role="timer">{countdown}</strong>
        <p>{focus.finished ? '本轮已结束' : focus.running ? '专注中' : '已暂停'} · 已专注 {clock.elapsed}</p>
        <div className="clock-actions">
          {active && <button type="button" className="button subtle" disabled={busy} onClick={() => void request({ action: focus.running ? 'pause' : 'resume' })}>
            {focus.running ? <><Pause size={15} />暂停</> : <><Play size={15} />继续</>}
          </button>}
          <button type="button" className="button subtle" disabled={busy} onClick={() => void request({ action: 'extend', minutes: 5 })}><Plus size={15} />加时 5 分钟</button>
          <button type="button" className="button subtle" disabled={busy} onClick={() => void request({ action: 'stop' })}><Square size={13} />{focus.finished ? '收好记录' : '结束'}</button>
        </div>
      </section>}
      <form className="clock-setup" onSubmit={(event) => {
        event.preventDefault();
        if (canStart) void request({ action: 'start', minutes: +minutes, ...(selected ? { taskId: selected.id } : {}) });
      }}>
        <label>关联事项
          <select value={selected?.id ?? ''} onChange={(event) => setTask(event.target.value)} disabled={busy || schedule.loading}>
            <option value="">自由专注</option>
            {options.map((item) => <option key={item.id} value={item.id}>{item.startMs !== null ? localTime(item.startMs) + ' ' : ''}{item.title}</option>)}
          </select>
        </label>
        <label>时长（分钟）<input type="number" min={1} max={1440} step={1} value={minutes} required disabled={busy} onChange={(event) => setMinutes(event.target.value)} /></label>
        <button type="submit" className="button primary" disabled={!canStart}><Play size={14} />{active ? '切换专注' : '开始专注'}</button>
      </form>
      {schedule.failed && <p>暂时无法读取今日事项。<button type="button" className="button subtle" onClick={schedule.refresh}>重新读取</button></p>}
      {task && !selected && !schedule.loading && <p role="alert">事项已变更。<button className="button subtle" onClick={() => setTask('')}>取消关联</button></p>}
      <p>{active && '切换会结束本轮。'}专注结束只记录用时，完成事项需手动勾选。</p>
      <section className="clock-reminders" aria-label="提醒中心">
        <h3><Bell size={16} />提醒{missed > 0 && <span>错过 {missed} 条</span>}</h3>
        {!state.reminders.length && <p>没有待处理的提醒。</p>}
        {state.reminders.map((item) => <article key={item.id}>
          <div><strong>{item.title}</strong><p>{item.missed ? '已错过 · ' : ''}{localDay(item.dueMs) !== day && localDay(item.dueMs) + ' '}{localTime(item.dueMs)}</p></div>
          <button type="button" className="button subtle" disabled={busy} onClick={() => void request({ action: 'snooze', id: item.id, minutes: 5 })}>延后 5 分钟</button>
          <button type="button" className="button subtle" disabled={busy} onClick={() => void request({ action: 'dismiss', id: item.id })}>知道了</button>
        </article>)}
      </section>
    </div>}
  </ScheduleDialog>;
}

export function MainClock({ stamp }: { stamp: number }) {
  const clock = useClock(stamp);
  const [open, setOpen] = useState(false);
  return <>
    <ClockButton icon="play" clock={clock} onOpen={() => setOpen(true)} />
    {open && <ClockPanel clock={clock} stamp={stamp} onClose={() => setOpen(false)} />}
  </>;
}
