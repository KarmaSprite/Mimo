// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { checkpoint, draftSlot, readRecovery } from './recovery';
import { savedPrefs } from './portable';

afterEach(() => { localStorage.clear(); vi.useRealTimers(); });
const draft = { text: '明早领书', images: [], selected: false, reference: '2026-12-31', requestId: crypto.randomUUID() };

it('跨年重试保留原始参考日，旧快照使用暂存日，七天后过期', () => {
  vi.useFakeTimers();
  const at = Date.parse('2027-01-01T00:02:00+08:00');
  vi.setSystemTime(at);
  checkpoint(draft);
  vi.setSystemTime(at + 86400000);
  expect(readRecovery()).toMatchObject({ reference: '2026-12-31', requestId: draft.requestId });
  localStorage.setItem(draftSlot, JSON.stringify({ ...readRecovery(), reference: undefined }));
  expect(readRecovery()?.reference).toBe('2027-01-01');
  vi.setSystemTime(at + 7 * 86400000);
  expect(readRecovery()).toBeNull();
  expect(localStorage.getItem(draftSlot)).toBeNull();
});

it('恢复未提交文本保留重试编号，不进入偏好备份，保存或丢弃后清除', () => {
  checkpoint(draft);
  expect(readRecovery()).toMatchObject({ text: draft.text, requestId: draft.requestId });
  expect(savedPrefs()).not.toContain(draft.text);
  checkpoint();
  expect(readRecovery()).toBeNull();
});

it('排除划词和图片内容，忽略损坏与过期快照', () => {
  checkpoint({ ...draft, selected: true });
  expect(readRecovery()).toBeNull();
  checkpoint({ ...draft, images: [new File(['content'], 'private.png')] });
  expect(readRecovery()).toMatchObject({ attachments: true, requestId: null });
  expect(localStorage.getItem(draftSlot)).not.toContain('private.png');
  localStorage.setItem(draftSlot, JSON.stringify({ ...readRecovery(), at: 1 }));
  expect(readRecovery()).toBeNull();
  localStorage.setItem(draftSlot, '{');
  expect(readRecovery()).toBeNull();
});
