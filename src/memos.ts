import type { JSONContent } from '@tiptap/core';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export type Scope = 'active' | 'archived' | 'trash';
export type Action =
  | 'pin' | 'unpin' | 'archive' | 'unarchive'
  | 'trash' | 'restore' | 'mask' | 'unmask' | 'purge';
export interface Attachment { id: string; mime: string }
export interface Memo {
  id: string;
  rev: number;
  title: string;
  plain: string;
  body: JSONContent | null;
  masked: boolean;
  pinned: boolean;
  archived: boolean;
  deletedMs: number | null;
  updatedMs: number;
  attachments: Attachment[];
  reference?: string | null;
}
export interface Save {
  requestId: string;
  id: string | null;
  expectedRevision: number | null;
  title: string;
  plain: string;
  body: JSONContent;
  images: File[];
  selected?: boolean;
  reference?: string;
}

export const listMemos = (scope: Scope, query: string) =>
  invoke<Memo[]>('memo_list', { scope, query });
export const getMemo = (id: string, reveal = false) =>
  invoke<Memo>('memo_get', { id, reveal });

async function encodeImage(file: File) {
  if (file.size === 0 || file.size > 8 * 1024 * 1024) throw 'invalid_image';
  const bytes = new Uint8Array(await file.arrayBuffer());
  // Use a multiple of three so only the last base64 block has padding.
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 24576) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))));
  }
  return parts.join('');
}

export async function saveMemo({ images, ...input }: Save) {
  if (images.length > 4) throw 'invalid_image';
  return invoke<Memo>('memo_save', { input: { ...input, images: await Promise.all(images.map(encodeImage)) } });
}

export function changeMemo(memo: Memo, action: Action | 'complete', requestId: string = crypto.randomUUID()) {
  return invoke<Memo>('memo_change', {
    input: { id: memo.id, expectedRevision: memo.rev, action, requestId },
  });
}

export async function readImage(noteId: string, image: Attachment, reveal = false) {
  const data = await invoke<string>('memo_image', { noteId, imageId: image.id, reveal });
  return 'data:' + image.mime + ';base64,' + data;
}

interface Changed { id: string; rev: number; masked: boolean; source: string }
export const watchMemos = (callback: (change: Changed) => void) =>
  listen<Changed>('memo-changed', ({ payload }) => callback(payload));
