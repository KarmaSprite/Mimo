// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { checkpoint, draftSlot, readRecovery } from './recovery';
import { savedPrefs } from './portable';

afterEach(() => localStorage.clear());
const draft = { text: '明早领书', images: [], selected: false, requestId: crypto.randomUUID() };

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
