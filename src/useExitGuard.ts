import { checkpoint } from './recovery';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { MemoEditorHandle } from './MemoEditor';

type Draft = { status: string } & NonNullable<Parameters<typeof checkpoint>[0]>;
type Decision = { token: number; sources: number };

export function useExitGuard(editor: RefObject<MemoEditorHandle | null>, main: boolean, ...drafts: Draft[]) {
  const latest = useRef(drafts);
  const [question, ask] = useState<Decision>();
  useLayoutEffect(() => { latest.current = drafts; });

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let attempt: number | undefined;
    const responses = main ? listen<[number, number]>('exit-drafts', ({ payload: [token, sources] }) => {
      if (!disposed && attempt === token) ask({ token, sources });
    }) : undefined;
    const requests = listen<number>('prepare-exit', async ({ payload: token }) => {
      if (disposed) return;
      attempt = token;
      ask(undefined);
      let ready = false;
      let dirty = false;
      try {
        editor.current?.revoke();
        const saved = await (editor.current?.flush() ?? true);
        const current = latest.current;
        if (!current.some(draft => draft.status === 'saving')) {
          dirty = !saved || current.some(({ status, text, images }) =>
            status === 'failed' || !!text || images.length > 0);
          ready = !dirty;
        }
      } catch {
        // A write still in flight or an unexpected save error must veto exit.
      }
      if (disposed || attempt !== token) return;
      await invoke('exit_result', { token, ready, dirty }).catch(() => undefined);
    });
    void Promise.all([requests, responses]).then(() => {
      if (!disposed) return invoke('exit_ready');
    }).catch(() => undefined);
    return () => {
      disposed = true;
      for (const sub of [requests, responses]) void sub?.then(stop => stop()).catch(() => undefined);
    };
  }, [editor, main]);

  if (!question) return;
  const { token, sources } = question;
  return {
    token, sources,
    decide: async (discard: boolean) => {
      if (!discard) ask(old => old?.token === token ? undefined : old);
      const ordinary = latest.current[0];
      const clear = discard && !!ordinary && !!(ordinary.text || ordinary.images.length);
      if (clear) checkpoint();
      try {
        await invoke('exit_decision', { token, discard });
      } catch (error) {
        if (clear && latest.current[0] === ordinary) checkpoint(ordinary);
        throw error;
      }
      ask(old => old?.token === token ? undefined : old);
    },
  };
}
