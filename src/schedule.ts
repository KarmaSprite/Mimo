import { invoke } from '@tauri-apps/api/core';

export type ScheduleItemKind = 'fixed' | 'deadline' | 'unassigned';

export interface ScheduleItem {
  id: string;
  rev: number;
  kind: ScheduleItemKind;
  title: string;
  day: string;
  startMs: number | null;
  endMs: number | null;
  dueMs: number | null;
  place: string | null;
  evidence: string | null;
  sourceId: string | null;
  sourceRev: number | null;
  sourceLabel: string;
  fixed: boolean;
  locked: boolean;
  conflict: boolean;
  conflictWith: string[];
  reason: string | null;
  bucket: 'action' | 'later' | 'goal' | 'note' | null;
  goalDay: string | null;
  done: boolean;
  reminderMin: number | null;
}

export interface ScheduleDraft {
  action: 'add';
  title?: string;
  startMs?: number;
  endMs?: number;
  place?: string;
  reminderMin?: number;
  sourceId?: string;
  sourceRev?: number;
  evidence?: string;
}

export interface ScheduleView {
  day: string;
  items: ScheduleItem[];
}

export interface SchedulePreview {
  token: string;
  before: ScheduleItem | null;
  after: ScheduleItem;
  conflicts: ScheduleItem[];
}

export const listSchedule = (day: string) =>
  invoke<ScheduleView>('schedule_day', { day });
export const previewSchedule = (input: ScheduleDraft) =>
  invoke<SchedulePreview>('schedule_preview', { input });
export const confirmSchedule = (token: string) =>
  invoke<{ undoId: string | null; duplicate: boolean }>('schedule_confirm', { token });
export const undoSchedule = (undoId: string) =>
  invoke<void>('schedule_undo', { undoId });
export const reorderSchedule = (day: string, ids: string[]) =>
  invoke<void>('schedule_reorder', { day, ids });
export const notePlan = (id: string, rev: number, goalDay: string | null, done: boolean) =>
  invoke<void>('schedule_note_plan', { id, rev, goalDay, done });
