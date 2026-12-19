import { listen } from '@tauri-apps/api/event';
import { isTauri } from '@tauri-apps/api/core';
import { X } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { pins, type Pin } from './activity';
import { UnlockMedal } from './Medal';
import './pinNotice.css';

const key = 'mimo.pinNotices.v1';
const changed = 'mimo:pin-notices';
function preference() {
  try { return localStorage.getItem(key) !== 'off'; } catch { return false; }
}
function subscribe(read: () => void) {
  window.addEventListener(changed, read);
  window.addEventListener('storage', read);
  return () => {
    window.removeEventListener(changed, read);
    window.removeEventListener('storage', read);
  };
}
function useNotices() {
  return useSyncExternalStore(subscribe, preference);
}

export function PinPreference() {
  const enabled = useNotices();
  const [failed, warn] = useState(false);
  return <>
    <label>获得勋章时轻提示<input type="checkbox" checked={enabled} onChange={e => {
      try {
        localStorage.setItem(key, e.target.checked ? 'on' : 'off');
        window.dispatchEvent(new Event(changed));
        warn(false);
      } catch { warn(true); }
    }}/></label>
    {failed && <p role="alert">未能保存勋章提示设置，请检查本地存储。</p>}
  </>;
}

// Only an already visible main window may present the short-lived message.
// A mark on the existing navigation item is enough while editing or away.
export function usePinNotice(enabled: boolean, quiet: boolean, reading: boolean) {
  const show = useNotices();
  const [notice, setNotice] = useState<{ list: Pin[]; compact: boolean }>();
  const [held, hold] = useState(false);
  const [leaving, leave] = useState(false);
  useEffect(() => {
    if (!enabled || !show || quiet || reading || !isTauri()) {
      setNotice(undefined);
      return;
    }
    let live = true;
    let dragging = false;
    function hide() {
      setNotice(old => old && !old.compact ? { ...old, compact: true } : old);
    }
    const drag = () => { dragging = true; hide(); };
    const drop = () => { dragging = false; };
    const offscreen = () => { if (document.hidden) hide(); };
    const busy = () => dragging || document.hidden || !document.hasFocus() ||
      !!document.querySelector('dialog[open], [aria-modal=true], [data-dragging=true], [role=menu], [role=listbox]') ||
      document.activeElement?.matches('input:not([type=checkbox]), textarea, [contenteditable=true]');
    const sub = listen<string[]>('pins-earned', ({ payload }) => {
      if (!live || !Array.isArray(payload)) return;
      const fresh = pins.filter(p => payload.includes(p.code));
      if (!fresh.length) return;
      const compact = !!busy();
      setNotice(old => ({ list: [...new Set([...fresh, ...(old?.list ?? [])])], compact }));
    });
    void sub.catch(() => undefined);
    document.addEventListener('visibilitychange', offscreen);
    document.addEventListener('beforeinput', hide);
    document.addEventListener('compositionstart', hide);
    document.addEventListener('dragstart', drag);
    document.addEventListener('dragend', drop);
    window.addEventListener('blur', hide);
    return () => {
      live = false;
      void sub.then(stop => stop()).catch(() => undefined);
      document.removeEventListener('visibilitychange', offscreen);
      document.removeEventListener('beforeinput', hide);
      document.removeEventListener('compositionstart', hide);
      document.removeEventListener('dragstart', drag);
      document.removeEventListener('dragend', drop);
      window.removeEventListener('blur', hide);
    };
  }, [enabled, show, quiet, reading]);
  useEffect(() => {
    leave(false);
    if (!notice || notice.compact || held) return;
    const fade = window.setTimeout(() => leave(true), 5800);
    const id = window.setTimeout(() => setNotice({ ...notice, compact: true }), 6000);
    return () => { window.clearTimeout(fade); window.clearTimeout(id); };
  }, [notice, held]);
  useEffect(() => { if (!notice || notice.compact) hold(false); }, [notice]);
  return { notice: show && !quiet && !reading ? notice : undefined, leaving, hold, dismiss: () => setNotice(undefined) };
}

export function PinNotice({ list, leaving, hold, dismiss, open }: {
  list: Pin[]; leaving: boolean; hold: (value: boolean) => void; dismiss: () => void; open: (code: string) => void;
}) {
  const first = list[0];
  const message = first.name + (list.length > 1 ? ' 等 ' + list.length + ' 枚' : '');
  return <aside className="pin-notice" aria-label="新勋章" data-leaving={leaving || undefined} onPointerEnter={() => hold(true)}
    onPointerLeave={e => { if (!e.currentTarget.contains(document.activeElement)) hold(false); }}
    onFocus={() => hold(true)} onBlur={() => hold(false)}
    onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); dismiss(); } }}>
    <button type="button" onClick={() => open(first.code)} aria-label={'查看新勋章 ' + first.name}>
      <UnlockMedal key={first.code} pin={first}/>
      <span role="status">{first.series === 'weekly' ? '本周达成' : '勋章解锁'}<strong>{message}</strong></span>
    </button>
    <button type="button" aria-label="关闭勋章提示" onClick={dismiss}><X size={14}/></button>
  </aside>;
}
