// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { MemoList } from './MemoList';
import type { Memo } from './memos';

it('长列表支持首尾与跨页，遮挡的标题和摘要不会出现在列表里', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('aside'));
  const root = createRoot(host);
  const memos = Array.from({length:1200}, (_,i) => ({
    id: String(i), plain: '私密正文' + i, title: '事项' + i, masked: i === 1199,
    attachments: [], updatedMs: 1000, pinned:false,
  } as unknown as Memo));
  const key = async (key:string) => act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', {bubbles:true, key}));
  });
  try {
    await act(async () => root.render(<MemoList memos={memos} selectedId={null} empty="" onSelect={vi.fn()} />));
    expect(host.querySelectorAll('li').length).toBeLessThan(40);
    await act(async () => host.querySelector('button')!.focus());
    await key('End');
    expect(document.activeElement?.parentElement?.getAttribute('aria-posinset')).toBe('1200');
    expect(host.textContent).not.toContain('私密正文1199');
    expect(host.textContent).not.toContain('事项1199');
    await key('ArrowUp');
    expect(document.activeElement?.textContent).toContain('事项1198');
    await key('Home');
    expect(document.activeElement?.textContent).toContain('事项0');
    await key('PageDown');
    expect(Number(document.activeElement?.getAttribute('data-index'))).toBeGreaterThan(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
