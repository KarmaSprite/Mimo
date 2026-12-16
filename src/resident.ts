import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useSyncExternalStore } from 'react';

export interface Resident {
  theme: 'light' | 'dark' | 'system';
  glass: boolean;
  glassUnavailable?: boolean;
  clarity: number;
  reduced: boolean;
  shortcut: string;
  hotkey: boolean;
  floating: boolean;
  floatLayer: 'desktop' | 'smart' | 'always';
  riseMinutes: number;
  holdAfterRise: boolean;
  countdownMinutes: number;
  pinned: boolean;
  paused: boolean;
  silent: boolean;
  manual: boolean;
  releaseFailed?: boolean;
  fullscreen: boolean;
  fullscreenPolicy: 'hide' | 'silent' | 'ignore';
  games: string[];
  exceptions: string[];
  mode: 'capsule' | 'next' | 'wide' | 'quick';
}

const initial: Resident = {
  theme: 'system', glass: true, clarity: 80, reduced: false, shortcut: 'Alt+Q', hotkey: true,
  floating: true, floatLayer: 'smart', riseMinutes: 10, holdAfterRise: false, countdownMinutes: 10,
  pinned: false, paused: false, manual: false, silent: false,
  fullscreen: true, fullscreenPolicy: 'hide', games: [], exceptions: [], mode: 'quick',
};
let state = initial;
const subscribers = new Set<() => void>();
let generation = 0;
function subscribe(listener: () => void) {
  subscribers.add(listener);
  return () => { subscribers.delete(listener); };
}
export function useResident() {
  return useSyncExternalStore(subscribe, () => state);
}
export function applyTheme(prefs: Resident, target: HTMLElement, light: boolean) {
  target.dataset.theme = prefs.theme === 'system' ? (light ? 'light' : 'dark') : prefs.theme;
  target.dataset.glass = prefs.glass && !prefs.glassUnavailable ? 'on' : 'off';
  target.dataset.direct = prefs.glass && prefs.clarity === 100 ? 'on' : 'off';
  target.style.setProperty('--clarity', String((prefs.clarity ?? initial.clarity) / 100));
  target.dataset.motion = prefs.reduced ? 'reduced' : 'full';
}
function accept(value: Resident) {
  if (!value || !['dark', 'light', 'system'].includes(value.theme)) return;
  generation++;
  state = { ...initial, ...value };
  applyTheme(state, document.documentElement, window.matchMedia?.('(prefers-color-scheme: light)').matches ?? false);
  subscribers.forEach((notify) => notify());
}
export async function setResident(patch: Partial<Resident>) {
  const serial = generation;
  const next = await invoke<Resident>('resident_write', { patch });
  if (generation === serial) accept(next);
  return next;
}
// One connection per webview for its entire lifetime, even with the settings page closed.
export function connectResident() {
  if (!isTauri()) return;
  const light = window.matchMedia('(prefers-color-scheme: light)');
  const sync = () => applyTheme(state, document.documentElement, light.matches);
  sync();
  light.addEventListener('change', sync);
  void listen<Resident>('resident-changed', ({ payload }) => accept(payload))
    .catch(() => undefined).then(async () => {
      const serial = generation;
      const prefs = await invoke<Resident>('resident_read');
      if (serial === generation) accept(prefs);
    }).catch(() => undefined);
}
