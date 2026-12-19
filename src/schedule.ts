import { invoke } from '@tauri-apps/api/core';

export type ScheduleItemKind = 'fixed' | 'deadline' | 'unassigned' | 'block' | 'course';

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
  missed?: boolean;
  taskDay?: string | null;
  reminderMin: number | null;
  parentId?: string | null;
  minutes?: number | null;
}

export interface ScheduleDraft {
  action: 'add' | 'edit';
  id?: string;
  rev?: number;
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
  cancelledCourseReview?: boolean;
  items: ScheduleItem[];
}

export interface SchedulePreview {
  token: string;
  before: ScheduleItem | null;
  after: ScheduleItem;
  conflicts: ScheduleItem[];
}

export interface PlanTask {
  id: string;
  rev: number;
  minutes?: number;
  minChunk?: number;
  locked?: boolean;
}

export interface PlanInterval {
  startMs: number;
  endMs: number;
}

export interface PlanDraft {
  day: string;
  action: 'place' | 'remove' | 'adjust' | 'courseMove' | 'courseCancel';
  tasks: PlanTask[];
  startMs?: number;
  endMs?: number;
  breaks?: PlanInterval[];
  bufferMin?: number;
  place?: string;
}

export interface PlanPreview {
  token: string | null;
  changes: { before: ScheduleItem | null; after: ScheduleItem | null; reason: string }[];
  skipped: { title: string; reason: string }[];
  free: PlanInterval[];
}

export const listSchedule = (day: string, widgetTaskIds?: string[]) =>
  invoke<ScheduleView>('schedule_day', widgetTaskIds ? { day, widgetTaskIds } : { day });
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
export const planCandidates = (day: string) =>
  invoke<ScheduleItem[]>('plan_candidates', { day });
export const previewPlan = (input: PlanDraft) =>
  invoke<PlanPreview>('plan_preview', { input });
export const confirmPlan = (token: string) =>
  invoke<{ undoId: string | null; duplicate: boolean }>('plan_confirm', { token });
