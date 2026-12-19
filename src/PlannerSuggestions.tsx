import { GripVertical, Sparkle, X } from 'lucide-react';
import { useState, type DragEvent } from 'react';
import { localDay, localTime, shiftDay, stamp } from './ScheduleEditor';
import type { ScheduleItem } from './schedule';

const preferenceKey = 'deskplan.suggestions.disabled';
const dismissalPrefix = 'deskplan.suggestions.dismissed.';

export function suggestionsEnabled() {
  try { return localStorage.getItem(preferenceKey) !== '1'; }
  catch { return true; }
}

export function saveSuggestionPreference(enabled: boolean) {
  try { localStorage.setItem(preferenceKey, enabled ? '0' : '1'); }
  catch { /* The preference remains active in this view if storage is unavailable. */ }
}

function dismissedGroups(day: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(dismissalPrefix + day) ?? '[]');
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  } catch { return []; }
}

function rememberDismissal(day: string, group: string) {
  try {
    const today = localDay();
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(dismissalPrefix) && key.slice(dismissalPrefix.length) < today) localStorage.removeItem(key);
    }
    localStorage.setItem(dismissalPrefix + day, JSON.stringify([...new Set([...dismissedGroups(day), group])]));
  } catch { /* The current view can still dismiss the group. */ }
}

export function PlannerDragHandle({ item, disabled, onStart, onEnd }: {
  item: ScheduleItem; disabled: boolean;
  onStart: (event: DragEvent<HTMLElement>, item: ScheduleItem) => void; onEnd: () => void;
}) {
  return <span className="schedule-drag planner-drag" title="拖动安排执行时间" aria-hidden="true" draggable={!disabled}
    onDragStart={(event) => onStart(event, item)} onDragEnd={onEnd}><GripVertical size={16} /></span>;
}

export function PlannerSuggestions({ day, items, busy, onPlace, onDragStart, onDragEnd }: {
  day: string; items: ScheduleItem[]; busy: boolean; onPlace: (item: ScheduleItem) => void;
  onDragStart: (event: DragEvent<HTMLElement>, item: ScheduleItem) => void; onDragEnd: () => void;
}) {
  const group = JSON.stringify(items.map(({ id }) => id).sort());
  const [dismissed, setDismissed] = useState(() => dismissedGroups(day));
  const [expanded, setExpanded] = useState(false);
  if (items.length === 0 || dismissed.includes(group)) return null;
  return <section className="planner-suggestions" aria-label="排程建议">
    <div className="planner-suggestions-heading">
      <Sparkle size={20} aria-hidden="true" /><p>今天想安排这{items.length === 2 ? '两' : items.length}件事吗？</p>
      <button type="button" className="button subtle" aria-controls="planner-suggestion-items" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '看看'}</button>
      <button type="button" className="icon-button" aria-label="忽略这组建议" title="忽略这组建议" onClick={() => {
        rememberDismissal(day, group);
        setDismissed([...dismissed, group]);
      }}><X size={16} /></button>
    </div>
    <ul id="planner-suggestion-items" hidden={!expanded}>
      {items.map((item) => <li key={item.id}>
        <PlannerDragHandle item={item} disabled={busy} onStart={onDragStart} onEnd={onDragEnd} />
        <span>{item.title}</span>
        <button type="button" className="button subtle" disabled={busy} onClick={() => onPlace(item)}>留执行时间</button>
      </li>)}
    </ul>
  </section>;
}

const quarter = 15 * 60_000;

export function busyDuring(items: ScheduleItem[], id: string, start: number, minutes?: number | null) {
  const end = start + Math.max(1, minutes ?? 0) * 60_000;
  return items.some(entry => entry.id !== id && entry.startMs != null && entry.endMs != null &&
    ['course', 'fixed', 'block'].includes(entry.kind) && entry.startMs < end && entry.endMs > start);
}

export function PlannerDrop({ item, occupied, day, now, onPlace, onRemove }: {
  occupied: ScheduleItem[];
  item: ScheduleItem; day: string; now: number; onPlace: (time?: number) => void; onRemove: () => void;
}) {
  const [hovered, setHovered] = useState<number>();
  const start = Math.max(stamp(day, '00:00'), Math.ceil(now / quarter) * quarter);
  const end = stamp(shiftDay(day, 1), '00:00') - quarter;

  function timeAt(event: DragEvent<HTMLDivElement>) {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    if (width <= 0 || start > end) return undefined;
    const proportion = Math.max(0, Math.min(1, (event.clientX - left) / width));
    return start + Math.round((end - start) * proportion / quarter) * quarter;
  }

  const occupiedHere = hovered != null && busyDuring(occupied, item.id, hovered, item.minutes);
  return <div className="planner-drop-sticky">
    <div className="planner-drop">
      {start <= end && <div className="planner-drop-time" aria-label="拖到以下时间" onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        setHovered(timeAt(event));
      }} onDragLeave={event => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setHovered(undefined);
      }} onDrop={(event) => {
        event.preventDefault();
        const time = timeAt(event);
        if (time != null) onPlace(time);
      }}>
        <span>{localTime(start)}</span>
        <strong data-busy={occupiedHere || undefined}>
          {hovered === undefined ? '拖到开始时间' : localTime(hovered) + (occupiedHere ? ' 有安排' : '')}
        </strong>
        <span>{localTime(end)}</span>
      </div>}
      {item.kind === 'block' && <div className="planner-drop-memo" onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
      }} onDrop={(event) => { event.preventDefault(); onRemove(); }}>拖回备忘</div>}
    </div>
  </div>;
}
