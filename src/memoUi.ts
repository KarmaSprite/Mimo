import type { JSONContent } from '@tiptap/react';
import type { Memo } from './memos';

export function textDocument(text: string): JSONContent {
  return {
    type: 'doc',
    content: text.split(/\r\n?|\n/).map((line) => ({
      type: 'paragraph',
      ...(line.length > 0 ? { content: [{ type: 'text', text: line }] } : {}),
    })),
  };
}

export function memoTitle(memo: Memo) {
  if (memo.masked) return '已隐藏';
  const firstLine = memo.plain.split(/\r\n?|\n/).find((line) => line.trim())?.trim();
  return memo.title.trim() || firstLine || (memo.attachments.length > 0 ? '图片备忘' : '未命名备忘');
}

export function maskPreview(memo: Memo): Memo {
  return { ...memo, masked: true, title: '', plain: '', body: null, attachments: [], reference: null };
}

export function memoError(error: unknown) {
  switch (error) {
    case 'stale_revision': return '这条备忘已有新版本，当前编辑仍在本窗。';
    case 'not_found': return '这条备忘已移走或删除。';
    case 'storage_unavailable': return '本地存储暂时无法使用。';
    case 'invalid_image': return '图片无法读取，请检查文件格式和大小。';
    case 'invalid_input': return '输入超出保存限制。';
    case 'quick_inactive': return '遮挡状态未更改。请先点一下快记窗口，再点击眼睛。';
    case 'masked': return '这条备忘已开启遮挡。';
    default: return '本地写入失败，请重试。';
  }
}

export function addImages(existing: File[], incoming: File[]) {
  const valid = incoming.every((file) => (
    /^image\/(png|jpe?g|webp|gif)$/i.test(file.type) && file.size > 0 && file.size <= 8 * 1024 * 1024
  ));
  if (!valid) return { images: existing, error: '请选择 8 MB 以内的 PNG、JPEG、WebP 或 GIF 图片。' };
  if (existing.length + incoming.length > 4) return { images: existing, error: '每次最多添加 4 张图片。' };
  return { images: [...existing, ...incoming], error: '' };
}
