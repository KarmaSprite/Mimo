// Only the ordinary composer in the main WebView owns this slot. It is outside
// the preference allowlist and never holds external capture text or files.
export const draftSlot = 'mimo.unsent.v1';
const maxAge = 7 * 86400000;
export type Recovery = { text: string; at: number; attachments: boolean; requestId: string | null };

export function readRecovery(): Recovery | null {
  try {
    const raw = localStorage.getItem(draftSlot);
    if (!raw) return null;
    const v = JSON.parse(raw);
    if (typeof v?.text === 'string' && v.text.trim() && Number.isSafeInteger(v.at) &&
        v.at <= Date.now() && Date.now() - v.at < maxAge && typeof v.attachments === 'boolean' &&
        (v.requestId === null || (typeof v.requestId === 'string' && /^[a-f0-9-]{36}$/i.test(v.requestId)))) return v;
    localStorage.removeItem(draftSlot);
  } catch { /* A failed recovery must never prevent launching the editor. */ }
  return null;
}

export function checkpoint(draft?: { text: string; images: File[]; selected: boolean; requestId: string | null }) {
  try {
    if (!draft || draft.selected || !draft.text.trim()) localStorage.removeItem(draftSlot);
    else localStorage.setItem(draftSlot, JSON.stringify({
      at: Date.now(), text: draft.text, attachments: draft.images.length > 0,
      requestId: draft.images.length ? null : draft.requestId,
    }));
    return true;
  } catch { return false; }
}
