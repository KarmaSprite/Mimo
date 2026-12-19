import { invoke } from '@tauri-apps/api/core';

const keys = ['mimo.agenda.v1', 'mimo.teaching-term.v1', 'mimo.start.v1', 'mimo.greeting.v1', 'mimo.pinNotices.v1', 'deskplan.suggestions.disabled'];
export function savedPrefs() {
  return JSON.stringify(Object.fromEntries(keys.map(key => [key, localStorage.getItem(key)])));
}

export function restorePrefs(text: string) {
  const value = JSON.parse(text);
  if (!value || !keys.every(k => value[k] === null || typeof value[k] === 'string')) throw Error('invalid_input');
  for (const k of keys.slice(0,4)) if (value[k] !== null) JSON.parse(value[k]);
  const previous = JSON.parse(savedPrefs());
  function apply(data: Record<string, string | null>) {
    for (const k of keys) {
      if (data[k] === null) localStorage.removeItem(k);
      else localStorage.setItem(k, data[k]!);
    }
  }
  try { apply(value); } catch (error) { apply(previous); throw error; }
}

// Background writes and explicit backups share the same ordering barrier.
// A failed write must reject its own caller without poisoning later retries.
let pending = Promise.resolve();
let last = '';
function queuePrefs(payload: string, force = false) {
  const write = pending.then(async () => {
    if (!force && payload === last) return;
    await invoke('preferences_sync', { payload });
    last = payload;
  });
  pending = write.catch(() => undefined);
  return write;
}

export const syncPrefs = () => queuePrefs(savedPrefs(), true);

export async function connectPrefs() {
  try {
    const payload = await invoke<string | null>('preferences_sync', { payload: null });
    if (payload) restorePrefs(payload);
    const flush = () => {
      try { void queuePrefs(savedPrefs()).catch(() => undefined); }
      catch { /* Storage may be unavailable until the next visibility change. */ }
    };
    flush();
    window.addEventListener('storage', flush);
    window.addEventListener('mimo:agenda-changed', flush);
    window.addEventListener('mimo-term-change', flush);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', flush);
    window.setInterval(() => { if (!document.hidden) flush(); }, 30000);
  } catch { /* Never automatically overwrite preferences we could not read. */ }
}
