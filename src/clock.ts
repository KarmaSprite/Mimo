import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { listSchedule, type ScheduleItem } from './schedule';

interface ClockState {
  focus: {
    running: boolean;
    remainingMs: number;
    elapsedMs: number;
    taskId: string | null;
    title: string | null;
    finished: boolean;
  } | null;
  reminders: { id: string; title: string; dueMs: number; missed: boolean }[];
}

type ClockInput =
  | { action: 'start'; minutes: number; taskId?: string }
  | { action: 'extend'; minutes: number }
  | { action: 'pause' | 'resume' | 'stop' }
  | { action: 'dismiss' | 'snooze'; id: string; minutes?: number };

export function clockDuration(ms: number) {
  const seconds = Math.ceil(Math.max(0, ms) / 1000);
  return String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
}

// Invalidate the old view synchronously on a change, including a source being masked.
export function useDayItems(day: string, stamp: number, widgetTaskIds?: string[]) {
  const [version, setVersion] = useState(0);
  const [view, setView] = useState<{ key: string; items: ScheduleItem[] | null }>();
  const key = JSON.stringify([day, stamp, widgetTaskIds]);
  const refresh = useCallback(() => setVersion((value) => value + 1), []);
  useEffect(() => {
    if (!day) {
      setView(undefined);
      return;
    }
    let active = true;
    let reading = false;
    let ticket = 0;
    function read() {
      if (document.hidden || reading) return;
      reading = true;
      const id = ++ticket;
      function finish(items: ScheduleItem[] | null) {
        if (!active || id !== ticket) return;
        reading = false;
        if (!document.hidden) setView({ key, items });
      }
      void listSchedule(day, widgetTaskIds).then(result => finish(result.items), () => finish(null));
    }
    read();
    const wake = () => {
      // Ignore late reads from before hiding. Let the date owner render first
      // on wake (the day may have changed while the WebView was hidden).
      if (document.hidden) {
        ticket++;
        reading = false;
      } else if (!reading) refresh();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    window.addEventListener('pageshow', wake);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
      window.removeEventListener('pageshow', wake);
    };
  }, [key, day, version, refresh, widgetTaskIds]);
  function remove(item: ScheduleItem) {
    setView((old) => !old?.items ? old : { ...old, items: old.items.filter((entry) =>
      entry.id !== item.id || (entry.sourceRev ?? entry.rev) !== (item.sourceRev ?? item.rev)) });
  }
  const current = view?.key === key ? view.items : undefined;
  return { items: current ?? [], loading: current === undefined, failed: current === null, refresh, remove };
}

export function useClock(stamp: number) {
  const [snapshot, setSnapshot] = useState<{ value: ClockState; readAt: number }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now);
  const [visible, setVisible] = useState(() => !document.hidden);
  const generation = useRef(0);
  const sending = useRef(false);
  const reading = useRef<number | null>(null);
  const refreshPending = useRef(false);
  const mounted = useRef(true);

  const request = useCallback(async function syncClock(input?: ClockInput): Promise<void> {
    // Focus, wake and native broadcasts may race with a pending pause/resume.
    // Collapse them into one fresh read after the action has committed.
    if (!input && document.hidden) return;
    if (sending.current || (!input && reading.current !== null)) {
      if (!input) refreshPending.current = true;
      return;
    }
    const attempt = ++generation.current;
    if (input) {
      // A user action supersedes an outstanding read, even if its reply arrives last.
      reading.current = null;
      refreshPending.current = false;
      sending.current = true;
      setBusy(true);
    } else reading.current = attempt;
    try {
      const value = input
        ? await invoke<ClockState>('clock_action', { input })
        : await invoke<ClockState>('clock_read');
      if (attempt !== generation.current || (!input && refreshPending.current)) return;
      const readAt = Date.now();
      setSnapshot({ value, readAt });
      setNow(readAt);
      setError('');
    } catch {
      if (attempt === generation.current) {
        setError(input ? '操作未完成，请刷新后重试。' : '暂时无法读取专注和提醒。');
      }
    } finally {
      if (input) {
        sending.current = false;
        setBusy(false);
      } else if (reading.current === attempt) {
        reading.current = null;
      }
      if (!sending.current && reading.current === null && refreshPending.current && mounted.current) {
        refreshPending.current = false;
        void syncClock();
      }
    }
  }, []);

  useLayoutEffect(() => {
    if (!isTauri()) return;
    mounted.current = true;
    setSnapshot(undefined);
    if (!document.hidden) void request();
    return () => {
      mounted.current = false;
      generation.current += 1;
      reading.current = null;
      refreshPending.current = false;
    };
  }, [request, stamp]);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    function sync() {
      if (disposed) return;
      setVisible(!document.hidden);
      if (document.hidden) {
        if (reading.current !== null) generation.current += 1;
        reading.current = null;
        refreshPending.current = false;
      } else void request();
    }
    const subscription = listen('clock-changed', sync);
    void subscription.catch(() => undefined);
    window.addEventListener('focus', sync);
    window.addEventListener('pageshow', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      disposed = true;
      void subscription.then((stop) => stop()).catch(() => undefined);
      window.removeEventListener('focus', sync);
      window.removeEventListener('pageshow', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [request]);

  const focus = snapshot?.value.focus;
  const deadline = focus?.running && !focus.finished ? snapshot!.readAt + focus.remainingMs : null;
  useEffect(() => {
    if (deadline === null || !visible) return;
    // Only the visible countdown ticks. The native timer owns completion and elapsed time.
    let last = Date.now();
    let timer: number;
    function tick() {
      if (deadline === null || document.hidden) return;
      const time = Date.now();
      setNow(time);
      const jumped = time < last || time - last > 5000;
      last = time;
      if (time >= deadline || jumped) void request();
      if (time < deadline) timer = window.setTimeout(tick, (deadline - time) % 1000 || 1000);
    }
    // A resume can start anywhere inside a displayed second.
    const left = deadline - last;
    timer = window.setTimeout(tick, left > 0 ? left % 1000 || 1000 : 1000);
    return () => window.clearTimeout(timer);
  }, [deadline, visible, request]);
  const remaining = deadline === null ? (focus?.remainingMs ?? 25 * 60_000) : deadline - now;
  const elapsed = focus ? focus.elapsedMs + (deadline === null ? 0 : Math.max(0, Math.min(focus.remainingMs, focus.remainingMs - remaining))) : 0;
  const total = elapsed + Math.max(0, remaining);
  const progress = focus?.finished ? 1 : total ? Math.min(1, Math.max(0, elapsed / total)) : 0;
  // A displayed second is either spent or still remaining, never both.
  const spent = Math.floor(elapsed / 1000) * 1000;
  return { state: snapshot?.value, countdown: clockDuration(remaining), elapsed: clockDuration(spent), progress, request, busy, error };
}
