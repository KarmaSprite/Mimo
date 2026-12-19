import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useEffect, useRef, useState } from 'react';
import type { Activity } from './activity';
import { localDay, shiftDay, stamp } from './dates';
import './activityPane.css';

type ActivityView = typeof import('./ActivityPage').default;

// Delay only the indicator. A fast read can paint immediately, even on first mount.
function ActivityWait({ pending }: { pending: boolean }) {
  const [visible, show] = useState(false);
  useEffect(() => {
    if (!pending) { show(false); return; }
    const timer = window.setTimeout(() => show(true), 145);
    return () => window.clearTimeout(timer);
  }, [pending]);
  return <div className="activity-wait" data-visible={pending && visible || undefined} aria-hidden="true">
    <span className="brand-mark" />
  </div>;
}

export function ActivityPane({ revision, initialPin, onInspect }: {
  revision: number; initialPin?: string; onInspect: () => void;
}) {
  const [View, setView] = useState<ActivityView>();
  const [data, setData] = useState<Activity>();
  const [viewError, setViewError] = useState(false);
  const [failed, fail] = useState(false);
  const [retry, refresh] = useState(0);
  const [today, setDay] = useState(() => localDay());
  const displayedDay = useRef(today);

  // Start both requests on entry. Refreshing the summary never replaces the view.
  useEffect(() => {
    if (View) return;
    let active = true;
    void import('./ActivityPage').then(module => {
      if (active) setView(() => module.default);
    }, () => { if (active) setViewError(true); });
    return () => { active = false; };
  }, [View, retry]);

  useEffect(() => {
    let generation = 0;
    let disposed = false;
    let timer: number;
    function read() {
      window.clearTimeout(timer);
      if (disposed || document.hidden) {
        generation++;
        return;
      }
      const now = localDay();
      // Never present yesterday's summary under today's date during an IPC round trip.
      if (now !== displayedDay.current) setData(undefined);
      timer = window.setTimeout(read, Math.max(100, stamp(shiftDay(now, 1), '00:00') - Date.now()));
      const token = ++generation;
      void invoke<Activity>('activity_summary').then(value => {
        if (token !== generation || disposed) return;
        if (localDay() !== now) { read(); return; }
        displayedDay.current = now;
        setDay(now);
        setData(value);
        fail(false);
      }, () => { if (!disposed && token === generation) fail(true); });
    }
    read();
    // Focus, pageshow and visibility frequently arrive together on restore.
    let resumeTimer: number | undefined;
    const resume = () => {
      if (document.hidden) {
        window.clearTimeout(resumeTimer);
        resumeTimer = undefined;
        read();
      } else if (resumeTimer === undefined) {
        read();
        resumeTimer = window.setTimeout(() => { resumeTimer = undefined; }, 32);
      }
    };
    const sub = isTauri() ? listen('clock-changed', read) : undefined;
    void sub?.catch(() => undefined);
    window.addEventListener('focus', resume);
    window.addEventListener('pageshow', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      disposed = true;
      window.clearTimeout(resumeTimer);
      window.clearTimeout(timer);
      void sub?.then(stop => stop()).catch(() => undefined);
      window.removeEventListener('focus', resume);
      window.removeEventListener('pageshow', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [revision, retry]);

  const error = viewError || failed;
  const pending = !error && !(View && data);
  function retryLoad() {
    setViewError(false);
    fail(false);
    refresh(n => n + 1);
  }
  return <section className="activity-page" aria-label="统计" aria-busy={pending}>
    <ActivityWait pending={pending} />
    {pending && <span className="activity-status" role="status">正在读取统计…</span>}
    {error && <div className="activity-error" role="alert">
      {viewError ? '暂时无法打开统计页。' : '暂时无法读取统计。'}
      <button className="button" type="button" onClick={retryLoad}>重试</button>
    </div>}
    {View && data && <View data={data} today={today} initialPin={initialPin} onInspect={onInspect} />}
  </section>;
}
