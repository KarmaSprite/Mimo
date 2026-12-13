import { invoke } from '@tauri-apps/api/core';
import { beforeEach, expect, it, vi } from 'vitest';
import { changeMemo, getMemo, saveMemo, type Memo, type Save } from './memos';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
beforeEach(() => { vi.mocked(invoke).mockReset(); });

const draft: Save = {
  id: null, expectedRevision: null, requestId: 'fixture', title: '', plain: '图书馆',
  body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '图书馆' }] }] },
  images: [],
};

it('分块编码后仅发送图片字节，不附带文件名或路径', async () => {
  const bytes = Uint8Array.from({ length: 70001 }, (_, i) => i % 256);
  const file = new File([bytes], 'private-path.png', { type: 'image/png' });
  await saveMemo({ ...draft, images: [file] });
  expect(invoke).toHaveBeenCalledWith('memo_save', {
    input: { ...draft, images: [Buffer.from(bytes).toString('base64')] },
  });
});

it('图片超过限额时整次发送不会跨过命令边界', async () => {
  const file = new File(['x'], 'fixture.png');
  await expect(saveMemo({ ...draft, images: Array(5).fill(file) })).rejects.toBe('invalid_image');
  expect(invoke).not.toHaveBeenCalled();
});

it('仅发送动作和修订号，读取时默认不查看遮挡内容', async () => {
  const memo: Memo = {
    id: 'fixture', rev: 4, title: '隐私标题', plain: '合成原文', body: draft.body,
    masked: false, pinned: false, archived: false, deletedMs: null, updatedMs: 123, attachments: [],
  };
  await changeMemo(memo, 'mask', 'mask-test');
  expect(invoke).toHaveBeenCalledWith('memo_change', {
    input: { id: memo.id, expectedRevision: 4, action: 'mask', requestId: 'mask-test' },
  });
  await getMemo(memo.id);
  expect(invoke).toHaveBeenCalledWith('memo_get', { id: memo.id, reveal: false });
});
