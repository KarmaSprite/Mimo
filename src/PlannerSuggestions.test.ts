import { expect, it } from 'vitest';
import { busyDuring } from './PlannerSuggestions';
import type { ScheduleItem } from './schedule';

it('拖动预览识别跨入下一节课，允许紧邻并忽略自身', () => {
  const items = [{ id: 'class', kind: 'course', startMs: 600_000, endMs: 900_000 }] as ScheduleItem[];
  expect(busyDuring(items, 'memo', 0, 10)).toBe(false);
  expect(busyDuring(items, 'memo', 0, 11)).toBe(true);
  expect(busyDuring(items, 'memo', 900_000, 10)).toBe(false);
  expect(busyDuring(items, 'class', 610_000, 10)).toBe(false);
});
