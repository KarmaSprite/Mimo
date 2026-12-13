import { invoke } from '@tauri-apps/api/core';

export interface Proposal {
  kind: 'action' | 'event' | 'goal';
  intent: 'add' | 'change' | 'cancel' | 'link';
  title: string;
  evidence: string;
  timeText: string | null;
  startMs: number | null;
  endMs: number | null;
  dueMs: number | null;
  day: string | null;
  minutes: number | null;
  place: string | null;
  target: string | null;
  issues: string[];
}
export interface Entry {
  id: string;
  rev: number;
  masked: boolean;
  manual: boolean;
  sourceId: string | null;
  sourceRev: number | null;
  reminderMin: number | null;
  value: Proposal;
}
export interface Receipt {
  itemId: string;
  undoId: string | null;
  duplicate: boolean;
}
export interface Suggestion {
  token: string;
  value: Proposal;
  previous: Entry | null;
  blocked: boolean;
}
export interface Review {
  items: Suggestion[];
  question: string | null;
  notice: string;
  results: Entry[];
  queryDay: string | null;
  receipt: Receipt | null;
}
export interface Policy {
  mode: 'local' | 'manual' | 'hybrid';
  dailyLimit: number;
  follow: boolean;
  autoAdd: boolean;
}
export interface PolicyInfo extends Policy {
  configured: boolean;
  online: boolean;
  used: number;
}
export interface Analysis {
  id: string;
  rev: number;
  actionId: string;
  trigger: 'save' | 'organize' | 'edit';
  reference: string;
  selected: boolean;
}
export const preview = (text: string, reference: string, selected: boolean) =>
  invoke<Review>('interpret_preview', { text, reference, selected });
export const analyze = (input: Analysis) => invoke<Review>('interpret_memo', { input });
export const confirmSuggestion = (token: string) => invoke<Receipt>('confirm_suggestion', { token });
export const undoSuggestion = (undoId: string) => invoke<void>('undo_suggestion', { undoId });
export const readPolicy = () => invoke<PolicyInfo>('read_policy');
export const writePolicy = (input: Policy) => invoke<PolicyInfo>('write_policy', { input });
