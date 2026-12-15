import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

export interface Capture {
  captureId: number;
  kind: 'selected' | 'empty' | 'unsupported' | 'protected' | 'timeout' | 'manual';
  text: string;
}

export function listenForQuickInput(
  onCapture: (capture: Capture) => void,
  onDismiss: () => void,
  onFailure: () => void,
  label: 'main' | 'quick' = 'quick',
) {
  const target = { target: label };
  const subscriptions: UnlistenFn[] = [];
  let stopped = false;

  function stop() {
    stopped = true;
    for (const unsubscribe of subscriptions.splice(0)) unsubscribe();
  }

  function keep(unsubscribe: UnlistenFn) {
    if (stopped) unsubscribe();
    else subscriptions.push(unsubscribe);
  }

  // Register both handlers before letting Rust deliver a pending capture.
  void Promise.all([
    listen<Capture>('capture', ({ payload }) => {
      if (!stopped) onCapture(payload);
    }, target).then(keep),
    listen('dismiss', () => {
      if (!stopped) onDismiss();
    }, target).then(keep),
  ]).then(async () => {
    if (!stopped) await invoke('quick_ready');
  }).catch(() => {
    if (!stopped) {
      stop();
      onFailure();
    }
  });

  return stop;
}
