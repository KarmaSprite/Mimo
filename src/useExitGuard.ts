import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useEffect, useRef, type RefObject } from 'react';
import type { MemoEditorHandle } from './MemoEditor';

// A tray exit can arrive during the editor's autosave delay, even for a hidden window.
type Draft = { status: string; text: string; images: File[] };

export function useExitGuard(editor: RefObject<MemoEditorHandle | null>, ...drafts: Draft[]) {
  const latest = useRef(drafts);
  useEffect(() => { latest.current = drafts; });

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    const subscription = listen<number>('prepare-exit', async ({ payload: token }) => {
      if (disposed) return;
      let ready = false;
      try {
        editor.current?.revoke();
        const saved = await (editor.current?.flush() ?? true);
        const current = latest.current;
        if (!current.some((draft) => draft.status === 'saving')) {
          ready = (saved && current.every(({ status, text, images }) => status !== 'failed' && !text && !images.length)) ||
            window.confirm('仍有未保存的内容。确定放弃未保存的文字和图片并退出吗？取消后可复制草稿或重试。');
        }
      } finally {
        await invoke('exit_result', { token, ready });
      }
    });
    void subscription.then(() => {
      if (!disposed) return invoke('exit_ready');
    }).catch(() => undefined);
    return () => {
      disposed = true;
      void subscription.then((stop) => stop()).catch(() => undefined);
    };
  }, [editor]);
}
