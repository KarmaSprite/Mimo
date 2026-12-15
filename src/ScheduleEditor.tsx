import { TimeField } from './TimeField';
import { AlertTriangle, Bell, MapPin, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { ScheduleDraft, ScheduleItem, SchedulePreview as ChangePreview } from './schedule';

const zone = 'Asia/Shanghai';
const calendar = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
const clock = new Intl.DateTimeFormat('zh-CN', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fullDate = new Intl.DateTimeFormat('zh-CN', { timeZone: zone, month: 'long', day: 'numeric', weekday: 'long' });
const shortDate = new Intl.DateTimeFormat('zh-CN', { timeZone: zone, month: 'numeric', day: 'numeric' });

export const firstScheduleDay = '2000-01-01';
export const lastScheduleDay = '2099-12-31';

export const localDay = (ms = Date.now()) => calendar.format(ms);
export const localTime = (ms: number) => clock.format(ms);
export const dayLabel = (day: string) => fullDate.format(Date.parse(day + 'T00:00:00+08:00'));
export const shiftDay = (day: string, days: number) => localDay(Date.parse(day + 'T00:00:00+08:00') + days * 86_400_000);

export function stamp(day: string, time: string) {
  return Date.parse(day + 'T' + time + ':00+08:00');
}

function timeAt(ms: number, day: string) {
  return localDay(ms) === day ? localTime(ms) : shortDate.format(ms) + ' ' + localTime(ms);
}

export function timeRange(item: ScheduleItem, day: string) {
  if (item.kind === 'deadline') return item.dueMs === null ? '日期内' : timeAt(item.dueMs, day) + ' 前';
  if (item.kind === 'unassigned' && item.startMs === null) return item.day ? '仅定日期' : '时间未定';
  if (item.startMs === null) return '时间未定';
  const start = timeAt(item.startMs, day);
  const range = item.endMs === null ? start : start + '–' + timeAt(item.endMs, day);
  return item.kind === 'unassigned' ? range + ' 待安排' : range;
}

export function ScheduleDialog({ title, busy, onClose, children, dismissOutside = false }: {
  dismissOutside?: boolean;
  title: string;
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current;
    const previous = document.activeElement;
    if (node && typeof node.showModal === 'function') node.showModal();
    else node?.setAttribute('open', '');
    return () => {
      if (node?.open && typeof node.close === 'function') node.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => {
    const node = dialog.current;
    const target = node?.querySelector<HTMLElement>('[data-initial-focus]:enabled')
      ?? node?.querySelector<HTMLElement>('form:not([hidden]) input:not(:disabled)')
      ?? node?.querySelector<HTMLElement>('.schedule-dialog-heading h2');
    target?.focus({ preventScroll: true });
  }, [title]);
  return (
    <dialog ref={dialog} className="schedule-dialog" aria-labelledby="schedule-dialog-title"
      onClick={(event) => {
        if (!dismissOutside || busy || event.currentTarget !== event.target) return;
        const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
        if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && event.repeat && !event.nativeEvent.isComposing) event.preventDefault();
      }}
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
      <div className="schedule-dialog-heading">
        <h2 id="schedule-dialog-title" tabIndex={-1}>{title}</h2>
        <button type="button" className="icon-button" aria-label="关闭" onClick={onClose} disabled={busy}><X size={17} /></button>
      </div>
      {children}
    </dialog>
  );
}

export function ScheduleForm({ day, item, busy, hidden = false, onPreview, onClose }: {
  day: string;
  item?: ScheduleItem;
  hidden?: boolean;
  busy: boolean;
  onPreview: (input: ScheduleDraft) => void;
  onClose: () => void;
}) {
  const editing = item?.kind === 'fixed';
  const [title, setTitle] = useState(item?.title ?? '');
  const [startDay, setStartDay] = useState(item?.startMs == null ? day : localDay(item.startMs));
  const [startTime, setStartTime] = useState(item?.startMs == null ? '' : localTime(item.startMs));
  const [endDay, setEndDay] = useState(item?.endMs == null ? startDay : localDay(item.endMs));
  const [endTime, setEndTime] = useState(item?.endMs == null ? '' : localTime(item.endMs));
  const [place, setPlace] = useState(item?.place ?? '');
  const [reminder, setReminder] = useState(item?.reminderMin == null ? '' : String(item.reminderMin));
  const [error, setError] = useState('');

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const startMs = stamp(startDay, startTime);
    const endMs = endTime ? stamp(endDay, endTime) : undefined;
    if (!title.trim() || !Number.isFinite(startMs)) {
      setError('请填写标题、开始日期和时间。');
      return;
    }
    if (endMs !== undefined && (!Number.isFinite(endMs) || endMs <= startMs)) {
      setError('结束时间须晚于开始时间。跨天时请选择结束日期。');
      return;
    }
    if (title.trim().length > 200 || place.trim().length > 200) {
      setError('标题和地点最多各填写 200 字。');
      return;
    }
    setError('');
    onPreview({
      action: editing ? 'edit' : 'add',
      title: title.trim(),
      ...(editing ? { id: item.id, rev: item.rev } : {}),
      ...(!editing && item?.sourceId ? {
        sourceId: item.sourceId, sourceRev: item.sourceRev ?? item.rev, evidence: item.evidence ?? undefined,
      } : {}),
      startMs,
      endMs,
      place: place.trim(),
      reminderMin: reminder === '' ? undefined : Number(reminder),
    });
  }

  return (
    <form className="schedule-form" onSubmit={submit} hidden={hidden}>
      <fieldset disabled={busy || hidden}>
        <label>标题<input value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} required /></label>
        <div className="schedule-form-times">
          <label>开始日期<input type="date" min={firstScheduleDay} max={lastScheduleDay} value={startDay} required onChange={(event) => {
            const next = event.target.value;
            if (endDay === startDay) setEndDay(next);
            setStartDay(next);
          }} /></label>
          <label>开始时间<TimeField value={startTime} required onChange={(value) => setStartTime(value)} /></label>
          <label>结束日期<input type="date" min={firstScheduleDay} max={lastScheduleDay} value={endDay} onChange={(event) => setEndDay(event.target.value)} /></label>
          <label>结束时间 <small>选填</small><TimeField value={endTime} onChange={(value) => setEndTime(value)} /></label>
        </div>
        <label>地点 <small>选填</small><input value={place} maxLength={200} onChange={(event) => setPlace(event.target.value)} /></label>
        <label>提前提醒（分钟） <small>选填</small><input type="number" min={0} max={1440} step={1} value={reminder}
          onChange={(event) => setReminder(event.target.value)} aria-describedby="schedule-reminder-hint" /></label>
        <p id="schedule-reminder-hint" className="schedule-field-hint">托盘运行时提醒，退出期间错过的提醒可在重启后查看。</p>
      </fieldset>
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="schedule-dialog-actions">
        <button type="button" className="button subtle" disabled={busy} onClick={onClose}>取消</button>
        <button type="submit" className="button primary" disabled={busy}>{busy ? '正在生成预览…' : '查看预览'}</button>
      </div>
    </form>
  );
}

function ChangeItem({ item }: { item: ScheduleItem }) {
  return (
    <>
      <strong>{item.title}</strong>
      <span>{dayLabel(item.day)} · {timeRange(item, item.day)}</span>
      {item.place && <span><MapPin size={13} />{item.place}</span>}
      {item.reminderMin !== null && <span><Bell size={13} />提前 {item.reminderMin} 分钟提醒</span>}
    </>
  );
}

export function SchedulePreview({ preview, busy, onConfirm, onClose }: {
  preview: ChangePreview;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <div className="schedule-preview">
      <div className="schedule-preview-changes">
        {preview.before && <section><h3>原安排</h3><ChangeItem item={preview.before} /></section>}
        <section><h3>{preview.before ? '修改后的安排' : '新增安排'}</h3><ChangeItem item={preview.after} /></section>
      </div>
      {preview.after.evidence && <blockquote>{preview.after.evidence}</blockquote>}
      {preview.conflicts.length > 0 && (
        <section className="schedule-preview-conflicts">
          <h3><AlertTriangle size={15} />与以下安排重叠</h3>
          <ul>{preview.conflicts.map((item) => <li key={item.id}><ChangeItem item={item} /></li>)}</ul>
        </section>
      )}
      <div className="schedule-dialog-actions">
        <button type="button" className="button subtle" disabled={busy} onClick={onClose}>取消</button>
        <button type="button" className="button primary" disabled={busy} onClick={onConfirm}>{busy ? '正在保存…' : '确认变更'}</button>
      </div>
    </div>
  );
}

export function GoalDateForm({ item, busy, onSave, onClose }: {
  item: ScheduleItem;
  busy: boolean;
  onSave: (day: string | null) => void;
  onClose: () => void;
}) {
  const [date, setDate] = useState(item.goalDay ?? '');
  return (
    <form className="schedule-form" onSubmit={(event) => { event.preventDefault(); onSave(date || null); }}>
      <p>{item.title}</p>
      <fieldset disabled={busy}>
        <label>考试日期<input type="date" min={firstScheduleDay} max={lastScheduleDay} value={date} onChange={(event) => setDate(event.target.value)} /></label>
      </fieldset>
      <div className="schedule-dialog-actions">
        <button type="button" className="button subtle" disabled={busy} onClick={onClose}>取消</button>
        <button type="submit" className="button primary" disabled={busy}>保存考试日期</button>
      </div>
    </form>
  );
}
