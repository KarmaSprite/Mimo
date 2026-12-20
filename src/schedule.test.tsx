// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScheduleView } from './ScheduleView';
import { placeInGap, projectAgenda, restoreArchived, setAgendaIntent } from './agenda';
import type { Memo } from './memos';
import type { PlanDraft, PlanPreview, ScheduleDraft, ScheduleItem, SchedulePreview, ScheduleView as ScheduleData } from './schedule';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => false }));

const today = '2026-12-17';
const tomorrow = '2026-12-18';
const time = (day: string, clock: string) => Date.parse(day + 'T' + clock + ':00+08:00');

function item(props: Pick<ScheduleItem, 'id' | 'kind' | 'title'> & Partial<ScheduleItem>): ScheduleItem {
  return {
    rev: 2, day: today, startMs: null, endMs: null, dueMs: null, place: null, evidence: null, sourceId: null, sourceRev: null,
    sourceLabel: '合成数据', fixed: props.kind === 'fixed', locked: false, conflict: false, conflictWith: [], reason: null, bucket: null,
    goalDay: null, done: false, reminderMin: null, ...props,
  };
}

const fixtures = [
  item({ id: 'entry:review', kind: 'fixed', title: '工作交接', place: '中厅', startMs: time(today, '11:00'), endMs: time(today, '12:00') }),
  item({ id: 'entry:retro', kind: 'fixed', title: '早间同步', place: '东厅', startMs: time(today, '08:00'), endMs: time(today, '08:30') }),
  item({ id: 'entry:report', kind: 'deadline', title: '实验报告', dueMs: time(today, '17:00'),
    evidence: '实验报告 17 点前交', sourceId: 'report', sourceRev: 12 }),
  item({ id: 'entry:dated', kind: 'unassigned', title: '上线复查', sourceId: 'dated', sourceRev: 9 }),
  item({ id: 'memo:laundry', kind: 'unassigned', title: '买洗衣液', bucket: 'action', sourceId: 'laundry', sourceRev: 7 }),
  item({ id: 'memo:rust', kind: 'unassigned', title: '有空学 Rust', bucket: 'later', sourceId: 'rust', sourceRev: 8, locked: true }),
  item({ id: 'memo:exam', kind: 'unassigned', title: '准备期末考试', bucket: 'goal', sourceId: 'exam', sourceRev: 9 }),
  item({ id: 'memo:room', kind: 'unassigned', title: '宿舍门牌 305', bucket: 'note', sourceId: 'room', sourceRev: 10 }),
];

let root: Root;
let container: HTMLDivElement;
let entries: ScheduleItem[];
let preview: SchedulePreview | null;
let rank: string[];
let dayRequest: ((day: string) => Promise<ScheduleData>) | null;
let previewRequest: (() => Promise<SchedulePreview>) | null;
let planRequest: ((input: PlanDraft) => PlanPreview) | null;
let planPreview: PlanPreview | null;
let planUndo: ScheduleItem[] | null;
let planStale: boolean;
let extraCandidates: ScheduleItem[];
const onSource = vi.fn();
const onCompose = vi.fn();

function readDay(day: string): ScheduleData {
  const ordered = (a: ScheduleItem, b: ScheduleItem) => {
    const order = (entry: ScheduleItem) => rank.includes(entry.id) ? rank.indexOf(entry.id) : Infinity;
    return order(a) - order(b);
  };
  const items = entries.filter((entry) => {
    if (entry.id.startsWith('memo:')) return true;
    if (entry.kind !== 'fixed') return entry.day === day || (entry.kind === 'unassigned' && !entry.day);
    if (entry.startMs === null) return false;
    return entry.startMs < time(nextDate(day), '00:00') && (entry.endMs ?? entry.startMs + 1) > time(day, '00:00');
  }).sort(ordered);
  const fixed = items.filter((entry) => entry.kind === 'fixed');
  return { day, items: items.map((entry) => {
    const conflicts = fixed.filter((other) => other !== entry && overlaps(entry, other));
    return { ...entry, conflict: conflicts.length > 0, conflictWith: conflicts.map((other) => other.title) };
  }) };
}

function nextDate(day: string) {
  return new Date(time(day, '00:00') + 32 * 3_600_000).toISOString().slice(0, 10);
}

function overlaps(first: ScheduleItem, second: ScheduleItem) {
  return first.kind === 'fixed' && second.kind === 'fixed'
    && first.startMs !== null && second.startMs !== null
    && first.startMs < (second.endMs ?? second.startMs + 1)
    && second.startMs < (first.endMs ?? first.startMs + 1);
}

function mockPreview(input: ScheduleDraft): SchedulePreview {
  if (!input.startMs || !input.title) throw new Error('缺少安排标题或开始时间');
  const after = item({
    id: input.id ?? 'entry:new', kind: 'fixed', title: input.title, day: new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(input.startMs),
    startMs: input.startMs, endMs: input.endMs ?? null, place: input.place || null, evidence: input.evidence ?? null,
    sourceId: input.sourceId ?? null, sourceRev: input.sourceRev ?? null, reminderMin: input.reminderMin ?? null,
  });
  return {
    token: 'preview-1', before: entries.find((entry) => entry.id === input.id) ?? null, after,
    conflicts: entries.filter((entry) => entry.id !== input.id && overlaps(after, entry)),
  };
}

function find<E extends Element>(selector: string, target: ParentNode = container): E {
  const element = target.querySelector<E>(selector);
  if (!element) throw new Error('找不到 ' + selector);
  return element;
}

function button(label: string, target: ParentNode = container) {
  const element = [...target.querySelectorAll('button')].find((entry) =>
    (entry.getAttribute('aria-label') ?? entry.textContent?.trim()) === label,
  );
  if (!element) throw new Error('找不到按钮 ' + label);
  return element;
}

function dialog() {
  return find<HTMLDialogElement>('dialog[open]');
}

function field(label: string, target: ParentNode = dialog()) {
  const element = [...target.querySelectorAll('label')].find((entry) => entry.textContent?.startsWith(label))?.querySelector('input');
  if (!element) throw new Error('找不到输入框 ' + label);
  return element;
}

const click = async (element: HTMLElement) => act(async () => element.click());

async function setValue(element: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function render(refreshStamp = 0, suggestionEntry = 0) {
  await act(async () => root.render(<ScheduleView refreshStamp={refreshStamp} suggestionEntry={suggestionEntry} onSource={onSource} onCompose={onCompose} />));
}

const currentDay = () => find<HTMLButtonElement>('.day-picker').value;
async function pickDate(day: string) {
  if (!container.querySelector('.day-calendar')) await click(find('.day-picker'));
  await setValue(find<HTMLInputElement>('input[aria-label="跳转日期"]'), day);
  await click(button('跳转'));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(time(today, '09:00'));
  vi.resetAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  entries = structuredClone(fixtures);
  preview = null;
  rank = [];
  dayRequest = null;
  previewRequest = null;
  planRequest = null;
  planPreview = null;
  planUndo = null;
  planStale = false;
  extraCandidates = [];
  localStorage.clear();
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === 'schedule_day') {
      const { day } = args as { day: string };
      return (dayRequest ? await dayRequest(day) : readDay(day)) as never;
    }
    if (command === 'memo_get') {
      const { id } = args as { id: string };
      const record = entries.find((entry) => entry.id === 'memo:' + id);
      if (!record) throw 'not_found';
      return { id, rev: record.sourceRev, archived: false, masked: false, deletedMs: null } as never;
    }
    if (command === 'memo_change') {
      const { input } = args as { input: { id: string; action: string; expectedRevision: number } };
      const record = entries.find((entry) => entry.id === 'memo:' + input.id);
      if (input.action !== 'complete' || !record || input.expectedRevision !== record.sourceRev) throw 'stale_revision';
      entries = entries.filter((entry) => entry !== record);
      return { id: input.id, rev: input.expectedRevision + 1, archived: true } as never;
    }
    if (command === 'schedule_preview') {
      const { input } = args as { input: ScheduleDraft };
      preview = previewRequest ? await previewRequest() : mockPreview(input);
      return preview as never;
    }
    if (command === 'schedule_confirm') {
      if (!preview || (args as { token: string }).token !== preview.token) throw 'stale_revision';
      entries = entries.filter(({ id }) => id !== preview!.after.id);
      entries.push(preview.after);
      return { undoId: 'undo-1', duplicate: false } as never;
    }
    if (command === 'schedule_undo') {
      if (planUndo && (args as { undoId: string }).undoId === 'plan-undo') {
        entries = planUndo;
        planUndo = null;
      } else entries = entries.filter((entry) => entry.id !== 'entry:new');
      return undefined as never;
    }
    if (command === 'schedule_reorder') {
      rank = (args as { ids: string[] }).ids;
      return undefined as never;
    }
    if (command === 'schedule_note_plan') {
      const { id, goalDay, done } = args as { id: string; goalDay: string | null; done: boolean };
      entries = entries.map((entry) => entry.sourceId === id ? { ...entry, goalDay, done } : entry);
      return undefined as never;
    }
    if (command === 'plan_candidates') {
      return [...entries.filter(({ kind }) => kind !== 'fixed' && kind !== 'course'), ...extraCandidates] as never;
    }
    if (command === 'plan_preview' && planRequest) {
      planPreview = planRequest((args as { input: PlanDraft }).input);
      return planPreview as never;
    }
    if (command === 'plan_confirm') {
      if (planStale || !planPreview || (args as { token: string }).token !== planPreview.token) throw 'stale_revision';
      planUndo = entries;
      for (const { before, after } of planPreview.changes) {
        if (before) entries = entries.filter(({ id }) => id !== before.id);
        if (after) entries = [...entries, after];
      }
      return { undoId: 'plan-undo', duplicate: false } as never;
    }
    throw new Error('未预期的日程操作 ' + command);
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('G04 日程页 DOM 交互', () => {
  it('短暂隐藏后同一日程直接可见，修订变化则立即撤下旧标题', async () => {
    await render();
    await click(button('今天'));
    const hidden = vi.spyOn(document, 'hidden', 'get');
    const toggle = async (value: boolean) => {
      hidden.mockReturnValue(value);
      await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    };
    const reads: Array<(data: ScheduleData) => void> = [];
    dayRequest = () => new Promise(resolve => reads.push(resolve));
    try {
      await toggle(true);
      expect(container.textContent).not.toContain('工作交接');
      await toggle(false);
      expect(reads).toHaveLength(1);
      expect(container.textContent).toContain('工作交接');
      expect(container.querySelector('.day-loading')).toBeNull();
      await toggle(true);
      await render(3);
      await toggle(false);
      await act(async () => reads[0](readDay(today)));
      expect(container.textContent).not.toContain('工作交接');
      await act(async () => reads[1]({ day: today, items: [] }));
      expect(container.querySelector('.day-loading')).toBeNull();
    } finally { hidden.mockRestore(); }
  });

  it('跨午夜唤醒跟随今天，主动翻到的日期在恢复时保持不动', async () => {
    await render();
    await click(button('今天'));
    expect(find('.time-greeting').textContent).not.toContain('夜深了');
    vi.setSystemTime(time(tomorrow, '00:02'));
    await act(async () => window.dispatchEvent(new Event('pageshow')));
    expect(currentDay()).toBe(tomorrow);
    expect(find('.time-greeting').textContent).toContain('夜深了');
    await pickDate('2026-12-24');
    expect(document.querySelector('.time-greeting')).toBeNull();
    vi.setSystemTime(time('2026-12-19', '09:00'));
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(currentDay()).toBe('2026-12-24');
  });

  it('按日显示过去、现在和下一项，截止及仅含日期的事项可独立回查', async () => {
    await render();
    await click(button('今天'));
    const timeline = find('.schedule-timeline');
    expect([...timeline.children].map((entry) => entry.querySelector('h3')?.textContent ?? '现在')).toEqual(['早间同步', '现在', '工作交接']);
    expect(find('.schedule-event.is-past').textContent).toContain('早间同步');
    expect(find('.schedule-up-next').textContent).toContain('下一项工作交接11:00中厅');
    const deadlines = find('#schedule-deadlines').parentElement!;
    expect(deadlines.textContent).toContain('17:00 前');
    expect(deadlines.textContent).toContain('仅定日期');
    const report = find('article', deadlines);
    expect(find('blockquote', report).textContent).toBe('实验报告 17 点前交');
    await click(button('打开原文', report));
    expect(onSource).toHaveBeenCalledWith('report');

    await click(button('后一天'));
    expect(currentDay()).toBe(tomorrow);
    await click(button('前一天'));
    expect(currentDay()).toBe(today);
    await pickDate('2026-12-24');
    await act(async () => root.render(null));
    await render();
    expect(currentDay()).toBe('2026-12-24');
    await click(button('记备忘'));
    expect(onCompose).toHaveBeenCalledOnce();
    await click(button('今天'));
    expect(currentDay()).toBe(today);
  });

  it('确认的行动保留原文时刻，不当成固定事件占用时间', async () => {
    entries.push(item({ id: 'entry:action', kind: 'unassigned', title: '复习英语', startMs: time(today, '11:30') }));
    await render();
    await click(button('今天'));
    const dated = find('#schedule-deadlines').parentElement!;
    expect(dated.textContent).toContain('11:30 待安排');
    expect(dated.textContent).toContain('复习英语');
    expect(find('.schedule-timeline').textContent).not.toContain('复习英语');
    expect(container.querySelectorAll('.schedule-event.is-conflict')).toHaveLength(0);
  });

  it('M43 手工会议预览保留重叠双方，取消只关闭，确认和撤销刷新日程', async () => {
    await render();
    await click(button('今天'));

    async function fill() {
      await click(button('添加日程'));
      await setValue(field('标题'), '设计会议');
      await setValue(field('开始时间'), '11:30');
      await setValue(field('结束时间'), '12:30');
      await setValue(field('地点'), '西厅');
      await setValue(field('提前提醒'), '0');
      await click(button('查看预览', dialog()));
    }

    await fill();
    expect(dialog().textContent).toContain('新增安排设计会议');
    expect(dialog().textContent).toContain('西厅');
    expect(dialog().textContent).toContain('开始时提醒');
    expect(dialog().textContent).toContain('工作交接');
    expect(dialog().textContent).toContain('中厅');
    await click(button('取消', dialog().querySelector('.schedule-preview')!));
    expect(invoke).not.toHaveBeenCalledWith('schedule_confirm', expect.anything());
    expect(container.querySelector('dialog')).toBeNull();

    await fill();
    await click(button('返回修改', dialog()));
    expect(field('地点').value).toBe('西厅');
    expect(field('开始时间').value).toBe('11:30');
    expect(field('提前提醒').value).toBe('0');
    expect(invoke).not.toHaveBeenCalledWith('schedule_confirm', expect.anything());
    await click(button('查看预览', dialog()));
    await click(button('确认变更', dialog()));
    expect(invoke).toHaveBeenCalledWith('schedule_confirm', { token: 'preview-1' });
    const conflicts = [...container.querySelectorAll('.schedule-event.is-conflict')].map((entry) => entry.textContent);
    expect(conflicts).toEqual([expect.stringContaining('与 设计会议（西厅） 重叠'), expect.stringContaining('与 工作交接（中厅） 重叠')]);
    await click(button('撤销'));
    expect(invoke).toHaveBeenCalledWith('schedule_undo', { undoId: 'undo-1' });
    expect(container.querySelectorAll('.schedule-event.is-conflict')).toHaveLength(0);
    expect(container.textContent).not.toContain('设计会议');
  });

  it('跨日只创建一项，日期跳到开始日，撤销回到申请日', async () => {
    await render();
    await click(button('今天'));
    await click(button('添加日程'));
    await setValue(field('标题'), '跨夜维护');
    await setValue(field('开始日期'), tomorrow);
    await setValue(field('开始时间'), '23:30');
    await setValue(field('结束日期'), '2026-12-19');
    await setValue(field('结束时间'), '01:00');
    await click(button('查看预览', dialog()));
    expect(invoke).toHaveBeenCalledWith('schedule_preview', { input: expect.objectContaining({
      startMs: time(tomorrow, '23:30'), endMs: time('2026-12-19', '01:00'),
    }) });
    await click(button('确认变更', dialog()));
    expect(currentDay()).toBe(tomorrow);
    expect(find('.schedule-timeline').textContent).toContain('跨夜维护');
    await click(button('后一天'));
    expect(find('.schedule-timeline').textContent).toContain('跨夜维护');
    expect(invoke).toHaveBeenCalledWith('schedule_confirm', { token: 'preview-1' });
    expect(entries.filter((entry) => entry.title === '跨夜维护')).toHaveLength(1);
    await click(button('撤销'));
    expect(currentDay()).toBe(today);
  });

  it('M36 只对未排备忘拖动、按钮排序和恢复，包括已锁顺序的条目', async () => {
    await render();
    await click(button('今天'));
    await click(button('上移 有空学 Rust'));
    expect(invoke).toHaveBeenLastCalledWith('schedule_day', { day: today });
    expect(invoke).toHaveBeenCalledWith('schedule_reorder', { day: today, ids: ['memo:rust', 'memo:laundry', 'memo:exam', 'memo:room'] });
    expect(document.activeElement?.getAttribute('data-memo-id')).toBe('memo:rust');

    const drag = find('[data-memo-id="memo:exam"] [draggable="true"]');
    const target = find('[data-memo-id="memo:rust"]');
    const start = new Event('dragstart', { bubbles: true });
    Object.defineProperty(start, 'dataTransfer', { value: { effectAllowed: '', setData: vi.fn() } });
    await act(async () => {
      drag.dispatchEvent(start);
      target.dispatchEvent(new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: -1 }));
      target.dispatchEvent(new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: -1 }));
    });
    expect(invoke).toHaveBeenCalledWith('schedule_reorder', { day: today, ids: ['memo:exam', 'memo:rust', 'memo:laundry', 'memo:room'] });
    await click(button('恢复自动排序'));
    expect(invoke).toHaveBeenCalledWith('schedule_reorder', { day: today, ids: [] });
  });

  it('M39 可补考试日期并标记待回顾，普通文本及目标没有完成勾选', async () => {
    await render();
    await click(button('今天'));
    expect(find('[data-memo-id="memo:room"]').querySelector('input[type=checkbox]')).toBeNull();
    const action = find<HTMLInputElement>('[data-memo-id="memo:laundry"] input[type=checkbox]');
    await click(action);
    expect(invoke).toHaveBeenCalledWith('memo_change', { input: {
      id: 'laundry', expectedRevision: 7, action: 'complete', requestId: expect.any(String),
    } });
    expect(container.querySelector('[data-memo-id="memo:laundry"]')).toBeNull();

    await click(button('补充考试日期'));
    await setValue(field('考试日期'), '2026-12-16');
    await click(button('保存考试日期', dialog()));
    expect(invoke).toHaveBeenCalledWith('schedule_note_plan', { id: 'exam', rev: 9, goalDay: '2026-12-16', done: false });
    const goal = find('[data-memo-id="memo:exam"]');
    expect(goal.textContent).toContain('待回顾');
    expect(goal.querySelector('input[type=checkbox]')).toBeNull();
  });

  it('从备忘手动添加可留空结束时间，并把当前修订和原文一起预览', async () => {
    entries = entries.map((entry) => entry.id === 'memo:rust' ? { ...entry, evidence: '等有空再学 Rust' } : entry);
    await render();
    await click(button('今天'));
    await click(button('设为固定安排', find('[data-memo-id="memo:rust"]')));
    expect(field('标题').value).toBe('有空学 Rust');
    await setValue(field('开始时间'), '13:30');
    await click(button('查看预览', dialog()));
    expect(invoke).toHaveBeenCalledWith('schedule_preview', { input: expect.objectContaining({
      startMs: time(today, '13:30'), endMs: undefined, sourceId: 'rust', sourceRev: 8, evidence: '等有空再学 Rust',
    }) });
    expect(dialog().textContent).toContain('等有空再学 Rust');
  });

  it('刷新拒绝晚到的来源预览，点击桌面和切回不清空日程或待办', async () => {
    let finishPreview: (value: SchedulePreview) => void = () => {};
    previewRequest = () => new Promise((resolve) => { finishPreview = resolve; });
    await render();
    await click(button('今天'));
    await click(button('设为固定安排', find('[data-memo-id="memo:rust"]')));
    await setValue(field('开始时间'), '13:00');
    await click(button('查看预览', dialog()));

    entries = entries.filter((entry) => entry.sourceId !== 'rust');
    await render(1);
    expect(container.textContent).not.toContain('有空学 Rust');
    expect(container.querySelector('dialog')).toBeNull();
    await act(async () => finishPreview(mockPreview({ action: 'add', title: '旧原文预览', startMs: time(today, '13:00') })));
    expect(container.textContent).not.toContain('旧原文预览');

    const calls = vi.mocked(invoke).mock.calls.length;
    const task = find('[data-memo-id="memo:laundry"]');
    await act(async () => window.dispatchEvent(new Event('blur')));
    expect(container.textContent).toContain('实验报告');
    expect(container.textContent).toContain('工作交接');
    expect(find('[data-memo-id="memo:laundry"]')).toBe(task);
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(vi.mocked(invoke).mock.calls).toHaveLength(calls);
    expect(find('[data-memo-id="memo:laundry"]')).toBe(task);
    expect(container.textContent).toContain('实验报告');
    expect(container.textContent).not.toContain('有空学 Rust');
  });

  it('切窗保留编辑现场，真正隐藏后撤回预览并保留独立草稿', async () => {
    await render();
    await click(button('今天'));
    await click(button('添加日程'));
    await setValue(field('标题'), '晚到草稿');
    await setValue(field('开始时间'), '11:30');
    await setValue(field('地点'), '西厅');
    await click(button('查看预览', dialog()));
    expect(find('.schedule-preview').textContent).toContain('工作交接');
    await act(async () => window.dispatchEvent(new Event('blur')));
    expect(find('.schedule-preview').textContent).toContain('工作交接');
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(container.querySelector('.schedule-preview')).toBeNull();
    expect(container.textContent).not.toContain('工作交接');
    expect(field('标题').value).toBe('晚到草稿');
    await render(1);
    hidden.mockRestore();
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(container.textContent).toContain('工作交接');
    expect(field('开始时间').value).toBe('11:30');
    expect(field('地点').value).toBe('西厅');
    expect(container.querySelector('.schedule-preview')).toBeNull();
  });

  it('保留没有日期的确认事项供回查，日期边界限制在 2000–2099 年', async () => {
    entries.push(item({ id: 'entry:unscheduled', kind: 'unassigned', title: '确认后待安排', day: '', sourceId: 'undated' }));
    await render();
    await click(button('今天'));
    const confirmed = find('[data-memo-id="entry:unscheduled"]');
    expect(confirmed.textContent).toContain('确认后待安排');
    expect(confirmed.textContent).not.toContain('仅定日期');
    expect(confirmed.querySelector('input, [title="拖动调整顺序"]')).toBeNull();
    expect(confirmed.textContent).not.toContain('设为固定安排');
    expect(confirmed.querySelector('.planner-drag[draggable="true"]')).not.toBeNull();
    await click(button('安排时间', confirmed));
    expect(dialog().textContent).toContain('确认后待安排');
    await click(button('取消', dialog()));
    await click(button('打开原文', confirmed));
    expect(onSource).toHaveBeenCalledWith('undated');

    await pickDate('1999-12-31');
    expect(button('跳转').disabled).toBe(true);
    expect(currentDay()).toBe(today);
    await pickDate('2000-01-01');
    expect(button('前一天').disabled).toBe(true);
    await pickDate('2099-12-31');
    expect(button('后一天').disabled).toBe(true);
    await click(button('添加日程'));
    expect(field('标题').maxLength).toBe(200);
    expect(field('地点').maxLength).toBe(200);
    expect(field('开始日期').min).toBe('2000-01-01');
    expect(field('结束日期').max).toBe('2099-12-31');
    await click(button('取消', dialog()));
    await click(button('今天'));
  });

  it('月历支持闰日、键盘跨月、Esc 返回和点外部关闭', async () => {
    await render();
    await pickDate('2024-02-29');
    const trigger = find<HTMLButtonElement>('.day-picker');
    const key = async (value: string) => act(async () => {
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true }));
    });
    await click(trigger);
    expect(document.activeElement).toBe(button('2024-02-29'));
    await key('ArrowRight');
    expect(document.activeElement).toBe(button('2024-03-01'));
    await key('PageUp');
    expect(document.activeElement).toBe(button('2024-02-01'));
    await key('Escape');
    expect(document.activeElement).toBe(trigger);
    expect(currentDay()).toBe('2024-02-29');
    await click(trigger);
    await act(async () => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
    expect(container.querySelector('.day-calendar')).toBeNull();
    await click(trigger);
    await click(button('2024-03-01'));
    expect(currentDay()).toBe('2024-03-01');
    await click(button('今天'));
  });

  it('换日中右栏保留内容，返回恢复当天滚动，刷新修订立即撤下旧备忘', async () => {
    await render();
    await click(button('今天'));
    const left = find<HTMLElement>('.agenda-left .agenda-scroll');
    const right = find<HTMLElement>('.agenda-right [data-memo-id="memo:rust"]');
    left.scrollTop = 91;
    let complete!: (data: ScheduleData) => void;
    dayRequest = () => new Promise((resolve) => { complete = resolve; });
    await click(button('后一天'));
    expect(right.isConnected).toBe(true);
    await act(async () => complete(readDay(tomorrow)));
    expect(left.scrollTop).toBe(0);
    await click(button('前一天'));
    await act(async () => complete(readDay(today)));
    expect(left.scrollTop).toBe(91);
    await click(button('后一天'));
    await render(7);
    expect(right.isConnected).toBe(false);
    expect(container.querySelector('.agenda-right [data-memo-id="memo:rust"]')).toBeNull();
    dayRequest = null;
    await click(button('今天'));
  });

  it('表单选日不提交预览，拒绝无效闰日并支持连续输入八位日期', async () => {
    await render();
    await click(button('添加日程'));
    const input = field('开始日期');
    await setValue(input, '2025-02-29');
    expect(input.validity.valid).toBe(false);
    await setValue(input, '20280228');
    expect(input.value).toBe('2028-02-28');
    await click(button('选择开始日期'));
    await click(button('2028-02-29'));
    expect(input.value).toBe('2028-02-29');
    expect(field('结束日期').value).toBe('2028-02-29');
    expect(invoke).not.toHaveBeenCalledWith('schedule_preview', expect.anything());
    expect(document.activeElement).toBe(button('选择开始日期'));
    await click(button('取消', dialog()));
  });

  it('快速切到另一日再返回时，过时同日结果不会覆盖最新数据', async () => {
    const pending: Array<{ day: string; resolve: (data: ScheduleData) => void }> = [];
    dayRequest = (day) => new Promise((resolve) => { pending.push({ day, resolve }); });
    await render();
    await click(button('今天'));
    await click(button('后一天'));
    await click(button('前一天'));
    expect(pending.map((request) => request.day)).toEqual([today, tomorrow, today]);
    await act(async () => pending[2].resolve(readDay(today)));
    await act(async () => pending[0].resolve({
      day: today, items: [item({ id: 'entry:old', kind: 'fixed', title: '已遮挡的旧日程' })],
    }));
    await act(async () => pending[1].resolve(readDay(tomorrow)));
    expect(find('.schedule-timeline').textContent).toContain('工作交接');
    expect(container.textContent).not.toContain('已遮挡的旧日程');
  });

});

function executionBlock(id: string, title: string, start: string, end: string, extras: Partial<ScheduleItem> = {}) {
  return item({ id, kind: 'block', title, startMs: time(today, start), endMs: time(today, end),
    minutes: (time(today, end) - time(today, start)) / 60_000, parentId: 'entry:report', ...extras });
}

async function dragEvent(target: Element, type: string, clientX = 0) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX });
  Object.defineProperty(event, 'dataTransfer', { value: { effectAllowed: '', dropEffect: '', setData: vi.fn() } });
  await act(async () => target.dispatchEvent(event));
}

describe('G09 空档待办', () => {
  const memo = (name: string) => entries.find((e) => e.id === 'memo:' + name)!;
  const meeting = () => entries.find((e) => e.id === 'entry:review')!;
  const at = (clock: string) => projectAgenda(entries, today, time(today, clock));

  it('拖入随手记后成为空档待办，保留原文且不指定时长', () => {
    const note = { ...memo('laundry'), bucket: 'note' as const, title: '灵感' };
    placeInGap(note, today, meeting());
    const entry = projectAgenda([note, meeting()], today, time(today, '10:59'));
    expect(entry.notes).toHaveLength(0);
    expect(entry.before(meeting().id)[0]).toMatchObject({ title: '灵感', bucket: 'action', startMs: null });
  });

  it('同一空档可重排，下一节开始才变灰，跨日保留待办并可重拖', () => {
    const a = memo('laundry');
    const b = memo('rust');
    placeInGap(a, today, meeting());
    placeInGap(b, today, meeting(), a.id);
    expect(at('10:59').before(meeting().id).map((e) => e.id)).toEqual([b.id, a.id]);
    expect(at('10:59').loose).toEqual([]);
    const expired = at('11:00');
    expect(expired.before(meeting().id).every((e) => e.missed && !e.done)).toBe(true);
    expect(expired.loose.map((e) => e.missed)).toEqual([true, true]);
    const nextDay = projectAgenda(entries, tomorrow, time(tomorrow, '00:00'));
    expect(nextDay.loose).toEqual([]);
    expect(nextDay.tasks.map((e) => e.id)).toEqual(expect.arrayContaining([a.id, b.id]));
    placeInGap(b, today, null);
    expect(at('11:01').before(meeting().id).map((e) => e.id)).toEqual([a.id]);
    expect(at('11:01').before(null)[0]).toMatchObject({ id: b.id, missed: false });
    expect(localStorage.getItem('mimo.agenda.v1')).not.toContain(a.title);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('一整天按课间和手动顺序收回未做事项，重新安排后的任务跨夜只回主窗', () => {
    const breakfast = item({ id: 'c1', kind: 'course', title: '高等数学', startMs: time(today, '08:00'), endMs: time(today, '09:40') });
    const lab = item({ id: 'c2', kind: 'course', title: '实验课', startMs: time(today, '10:00'), endMs: time(today, '11:45') });
    const shift = item({ id: 'f1', kind: 'fixed', title: '上班', startMs: time(today, '18:00'), endMs: time(today, '22:00') });
    const pickup = { ...memo('laundry'), id: 'memo:pickup', sourceId: 'pickup', title: '拿快递' };
    const report = { ...pickup, id: 'memo:report2', sourceId: 'report2', title: '交实验报告' };
    const buy = memo('laundry');
    const all = [breakfast, lab, shift, buy, report, pickup];
    const view = (clock: string) => projectAgenda(all, today, time(today, clock));
    const titles = (rows: ScheduleItem[]) => rows.map((row) => row.title);
    placeInGap(buy, today, shift);
    placeInGap(report, today, lab);
    placeInGap(pickup, today, lab, report.id);
    expect(titles(view('07:40').before(lab.id))).toEqual(['拿快递', '交实验报告']);
    expect(view('09:59').loose).toEqual([]);
    expect(titles(view('10:00').tasks)).toEqual(['拿快递', '交实验报告']);
    expect(view('10:00').loose.every((row) => row.missed && !row.done)).toBe(true);
    expect(titles(view('18:00').loose)).toEqual(['拿快递', '交实验报告', '买洗衣液']);
    placeInGap(pickup, today, null);
    expect(titles(view('22:00').before(null))).toEqual(['拿快递']);
    expect(titles(view('23:59').loose)).toEqual(['交实验报告', '买洗衣液']);
    const midnight = projectAgenda([pickup, report, buy], tomorrow, time(tomorrow, '00:00'));
    expect(midnight.loose).toHaveLength(0);
    expect(midnight.tasks).toHaveLength(3);
    expect(midnight.tasks.every((row) => !row.done && !row.missed)).toBe(true);
  });

  it('键盘放进课间或取消，原文和固定时间保持不变', async () => {
    await render();
    await click(button('今天'));
    const key = async (value: string) => act(async () => {
      find<HTMLElement>('[data-memo-id="memo:laundry"] .agenda-grip')
        .dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true }));
    });
    await key('ArrowLeft');
    expect(find('.agenda-hint').textContent).toContain('日程');
    await key('Escape');
    expect(container.querySelector('.agenda-gap')).toBeNull();
    await key('ArrowLeft');
    await key('Enter');
    expect(find('.agenda-gap .agenda-grip')).toBe(document.activeElement);
    expect(at('09:01').before(meeting().id)[0]).toMatchObject({ id: 'memo:laundry', startMs: null });
    await key('ArrowRight');
    await key('End');
    await key('Enter');
    expect(container.querySelector('.agenda-gap')).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith('plan_preview', expect.anything());
  });

  it('第一项归档未返回时能勾选另一项，失败只恢复原项', async () => {
    await render();
    await click(button('今天'));
    const checkbox = (id: string) => find<HTMLInputElement>('[data-memo-id="memo:' + id + '"] .agenda-check input');
    let reject!: (why: string) => void;
    vi.mocked(invoke).mockResolvedValueOnce({ id: 'laundry', rev: 7 })
      .mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    await click(checkbox('laundry'));
    expect(checkbox('laundry').checked).toBe(true);
    expect(checkbox('rust').disabled).toBe(false);
    await click(checkbox('rust'));
    await act(async () => reject('write_failed'));
    expect(checkbox('laundry').checked).toBe(false);
    expect(container.querySelector('[data-memo-id="memo:rust"]')).toBeNull();
    expect(find('[role=alert]').textContent).toContain('归档失败');
  });

  it('直接拖入两项之间再拖回，不隐式分配时长，不改手动排序', async () => {
    await render();
    await click(button('今天'));
    const source = find('.agenda-right [data-memo-id="memo:laundry"]');
    const target = find('.schedule-timeline .schedule-timed-row.is-current');
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 5, 200, 38));
    await dragEvent(source, 'dragstart');
    await dragEvent(target, 'dragover');
    await dragEvent(target, 'drop');
    const gap = find('.schedule-timeline [data-memo-id="memo:laundry"]');
    expect(gap.nextElementSibling).toBe(target);
    expect(container.querySelector('.agenda-right [data-memo-id="memo:laundry"]')).toBeNull();
    await dragEvent(gap, 'dragstart');
    await dragEvent(find('.agenda-right'), 'drop');
    expect(container.querySelector('.agenda-right [data-memo-id="memo:laundry"]')).not.toBeNull();
    expect(container.querySelector('.agenda-gap')).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith('schedule_reorder', expect.anything());
    expect(invoke).not.toHaveBeenCalledWith('plan_preview', expect.anything());
  });

  it('从课间拖回右侧指定顺序，写入失败后仍在原来的课间', async () => {
    const source = memo('laundry');
    placeInGap(source, today, meeting());
    await render();
    await click(button('今天'));
    const gap = find('.agenda-gap');
    const target = find('.agenda-right [data-memo-id="memo:rust"]');
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, -60, 200, 38));
    await dragEvent(gap, 'dragstart');
    vi.mocked(invoke).mockRejectedValueOnce('write_failed');
    await dragEvent(target, 'drop');
    expect(invoke).toHaveBeenCalledWith('schedule_reorder', expect.anything());
    expect(at('09:10').before(meeting().id)[0].id).toBe(source.id);
    expect(find('[role=alert]').textContent).toContain('顺序未保存');
  });

  it('归档失败保留空档与待办，成功归档后恢复原空档和未勾状态', async () => {
    const a = memo('laundry');
    placeInGap(a, today, meeting());
    await render();
    await click(button('今天'));
    vi.mocked(invoke).mockResolvedValueOnce({ id: 'laundry', rev: 7 }).mockRejectedValueOnce('write_failed');
    await click(find('.agenda-gap input'));
    expect(find('[role=alert]').textContent).toContain('归档失败');
    expect(find<HTMLInputElement>('.agenda-gap input').checked).toBe(false);
    await click(find('.agenda-gap input'));
    expect(container.querySelector('.agenda-gap')).toBeNull();
    entries.push({ ...a, sourceRev: 9 });
    await render(1);
    expect(find<HTMLInputElement>('.agenda-gap [aria-label="完成 买洗衣液"]').checked).toBe(false);
    expect(container.querySelector('.agenda-right [data-memo-id="memo:laundry"]')).toBeNull();
  });

  it.each(['有效','时间已过','改期','已删除'] as const)('归档恢复核对原位置和同组顺序 %s', async reason => {
    const anchor = meeting();
    placeInGap(memo('laundry'), today, anchor);
    placeInGap(memo('rust'), today, anchor);
    if (reason === '时间已过') vi.setSystemTime(time(today,'11:00'));
    if (reason === '改期') anchor.startMs = time(today,'10:30');
    if (reason === '已删除') entries = entries.filter(e => e.id !== anchor.id);
    const original = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (cmd, args) => {
      if (cmd === 'memo_change') return { id:'laundry', archived:false } as never;
      return original(cmd,args);
    });
    const { day } = await restoreArchived({id:'laundry',rev:8} as Memo);
    expect(day).toBe(reason === '有效' ? today : null);
    const agenda = projectAgenda(entries, today, Date.now());
    if (day) expect(agenda.before(anchor.id).map(i => i.sourceId)).toEqual(['laundry','rust']);
    else {
      expect(agenda.tasks.some(i => i.sourceId === 'laundry')).toBe(true);
      expect(agenda.before(anchor.id).some(i => i.sourceId === 'laundry')).toBe(false);
    }
  });

  it('本地日期损坏时保留原备忘，遮挡或版本过期不提交归档', async () => {
    localStorage.setItem('mimo.agenda.v1', JSON.stringify([
      { id: 'laundry', intent: { kind: 'work', day: 'bad_date' } },
    ]));
    await render();
    await click(button('今天'));
    const a = memo('laundry');
    vi.mocked(invoke).mockResolvedValueOnce({ id: 'laundry', rev: 8, masked: false });
    await click(find('[data-memo-id="memo:laundry"] input'));
    expect(find('[role=alert]').textContent).toContain('已有更新');
    entries = entries.filter((entry) => entry !== a);
    vi.mocked(invoke).mockResolvedValueOnce({ id: 'laundry', rev: 9, masked: true });
    await click(find('[data-memo-id="memo:laundry"] input'));
    expect(container.textContent).not.toContain(a.title);
    expect(invoke).not.toHaveBeenCalledWith('memo_change', expect.anything());
  });

  it('手动分类优先，日期提示可见，按日工作能请求补时，跨窗变更重新投影', async () => {
    setAgendaIntent('rust', { kind: 'work', day: today });
    setAgendaIntent('laundry', { kind: 'task', day: tomorrow });
    await render();
    await click(button('今天'));
    expect(find('[data-memo-id="memo:laundry"]').textContent).toContain('12月18日');
    const receive = vi.fn();
    window.addEventListener('mimo:request-time', receive, { once: true });
    await click(find('.agenda-work button'));
    expect(receive).toHaveBeenCalledWith(expect.objectContaining({
      detail: { day: today, memo: expect.objectContaining({ id: 'rust' }) },
    }));
    const row = '[data-memo-id="memo:room"]';
    await click(button('转为待办', find(row)));
    await act(async () => setAgendaIntent('room', { kind: 'note' }));
    expect(find(row).querySelector('input')).not.toBeNull();
    await act(async () => {
      localStorage.removeItem('mimo.agenda.v1');
      window.dispatchEvent(new StorageEvent('storage', { key: 'mimo.agenda.v1' }));
    });
    expect(find(row).querySelector('input')).toBeNull();
    expect(container.querySelector('.agenda-work')).toBeNull();
  });
});

describe('G05 本地排程', () => {
  it('调整节奏使用同窗选时，支持分钟精度、午夜、键盘取消和直接输入', async () => {
    await render();
    await click(button('今天'));
    await click(button('调整安排'));
    const start = field('允许开始');
    const end = field('允许结束');
    const press = async (key: string) => act(async () => {
      end.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
    expect(dialog().querySelector('input[type=time]')).toBeNull();
    await click(start);
    expect(find('.time-picker', dialog()).querySelectorAll('[role=option]')).toHaveLength(84);
    await click(find<HTMLElement>('.time-picker [aria-label="13时"]'));
    await click(find<HTMLElement>('.time-picker [aria-label="07分"]'));
    expect(start.value).toBe('13:07');
    expect(container.querySelector('.time-picker')).toBeNull();
    await setValue(end, '0000');
    expect(end.value).toBe('00:00');
    await press('ArrowDown');
    await press('ArrowUp');
    await press('ArrowRight');
    await press('End');
    expect(end.value).toBe('23:59');
    await press('Escape');
    expect(end.value).toBe('00:00');
    expect(dialog().querySelector('.time-picker')).toBeNull();
    await setValue(end, '25:91');
    await act(async () => { expect(end.checkValidity()).toBe(false); });
    expect(find('[role=alert]').textContent).toContain('请填写有效时间');
    await setValue(end, '22:03');
    await act(async () => { expect(end.checkValidity()).toBe(true); });
    await click(end);
    await act(async () => window.dispatchEvent(new Event('blur')));
    expect(dialog().querySelector('.time-picker')).toBeNull();
    expect(end.value).toBe('22:03');
  });

  it('M37/M38 仅在主动进入时读取建议，忽略当天同组，关闭后仍可手动安排', async () => {
    extraCandidates = [item({ id: 'entry:later-report', kind: 'deadline', title: '次日报告', day: tomorrow, dueMs: time(tomorrow, '17:00') })];
    await render();
    await click(button('今天'));
    await render(1);
    await act(async () => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    expect(invoke).not.toHaveBeenCalledWith('plan_candidates', expect.anything());
    await render(1, 1);
    expect(invoke).toHaveBeenCalledWith('plan_candidates', { day: today });
    const group = find<HTMLElement>('[aria-label="排程建议"]');
    expect(find('#planner-suggestion-items', group).hasAttribute('hidden')).toBe(true);
    await click(button('看看', group));
    expect(group.textContent).toContain('次日报告');
    expect(group.textContent).not.toContain('宿舍门牌');
    expect(group.querySelector('input')).toBeNull();
    await click(button('忽略这组建议', group));
    expect(container.querySelector('[aria-label="排程建议"]')).toBeNull();

    for (const entry of [2, 3, 4]) {
      await render(entry, entry);
      expect(container.querySelector('[aria-label="排程建议"]')).toBeNull();
    }
    await click(field('进入日程时显示排程建议', container));
    vi.mocked(invoke).mockClear();
    await render(5, 5);
    expect(invoke).not.toHaveBeenCalledWith('plan_candidates', expect.anything());
    await click(button('安排时间', find('[data-memo-id="memo:rust"]')));
    expect(field('执行分钟数').value).toBe('');
  });

  it('来源变更时显示停课核对提示，不把已停课程重新放进时间轴', async () => {
    dayRequest = async (day) => ({ day, items: [], cancelledCourseReview: true });
    await render();
    expect(container.textContent).toContain('本地仍保留停课记录');
    expect(container.querySelector('[data-kind="course"]')).toBeNull();
  });

  it('M40 放回单个执行块保留原截止和其他块，取消拖动无需写入，支持撤销', async () => {
    const block = executionBlock('block:report-1', '实验报告', '14:00', '14:30');
    const sibling = executionBlock('block:report-2', '实验报告', '15:00', '15:30');
    entries.push(block, sibling);
    planRequest = () => ({
      token: 'plan-1', changes: [{ before: block, after: null, reason: '移除该执行块' }], skipped: [], free: [],
    });
    await render();
    await click(button('今天'));
    const deadline = find('.schedule-deadlines article[data-kind="deadline"]');
    const deadlineHandle = find('.planner-drag', deadline);
    await dragEvent(deadlineHandle, 'dragstart');
    expect(container.querySelector('.planner-drop-time')).not.toBeNull();
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(container.querySelector('.planner-drop')).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith('plan_preview', expect.anything());

    await dragEvent(deadlineHandle, 'dragstart');
    const target = find('.planner-drop-time');
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 480, 32));
    await dragEvent(target, 'drop', 0);
    expect(field('开始时间').value).toBe('09:00');
    expect(field('执行分钟数').value).toBe('');
    await click(button('取消', dialog()));

    const handle = find('.schedule-timeline article[data-kind="block"] .planner-drag');
    await dragEvent(handle, 'dragstart');
    await dragEvent(find('.planner-drop-memo'), 'drop');
    expect(invoke).toHaveBeenCalledWith('plan_preview', { input: { day: today, action: 'remove', tasks: [{ id: block.id, rev: 2 }] } });
    expect(container.querySelectorAll('.schedule-timeline [data-kind="block"]')).toHaveLength(2);
    await click(button('应用变更', dialog()));
    expect(container.querySelectorAll('.schedule-timeline [data-kind="block"]')).toHaveLength(1);
    expect(find('.schedule-deadlines').textContent).toContain('实验报告');
    expect(find('.schedule-timeline').textContent).toContain('15:00–15:30');
    await click(button('撤销'));
    expect(container.querySelectorAll('.schedule-timeline [data-kind="block"]')).toHaveLength(2);
  });

  it('只提交手选事项与填写的时长，预览后可返回修改，过期时刷新并保留更新', async () => {
    const block = executionBlock('block:old', '复习旧安排', '13:00', '13:40');
    const locked = executionBlock('block:locked', '已锁复习', '15:00', '15:40', { locked: true });
    entries.push(block, locked);
    planRequest = () => ({
      token: 'plan-2',
      changes: [{ before: block, after: { ...block, startMs: time(today, '14:00'), endMs: time(today, '14:40') }, reason: '最早可用空档' }],
      skipped: [{ title: '实验报告', reason: '截止前没有足够空档' }], free: [{ startMs: time(today, '14:00'), endMs: time(today, '15:45') }],
    });
    await render();
    await click(button('今天'));
    await click(button('调整安排'));
    const group = find('[aria-label="本次调整的事项"]', dialog());
    expect(group.querySelectorAll('input:checked')).toHaveLength(0);
    expect(button('查看预览', dialog()).disabled).toBe(true);
    expect(group.textContent).not.toContain('已锁复习');
    await click(field('复习旧安排', group));
    await click(field('实验报告', group));
    const duration = find<HTMLInputElement>('input[aria-label="实验报告 执行分钟数"]', group);
    expect(duration.value).toBe('');
    await setValue(duration, '60');
    await setValue(field('允许开始'), '13:30');
    await setValue(field('允许结束'), '16:00');
    await click(button('添加休息', dialog()));
    await setValue(field('休息 1 开始'), '15:45');
    await setValue(field('休息 1 结束'), '16:00');
    await click(button('查看预览', dialog()));
    expect(invoke).toHaveBeenCalledWith('plan_preview', { input: expect.objectContaining({
      action: 'adjust', day: today, startMs: time(today, '13:30'), endMs: time(today, '16:00'),
      breaks: [{ startMs: time(today, '15:45'), endMs: time(today, '16:00') }],
      tasks: [{ id: 'entry:report', rev: 2, minutes: 60 }, { id: block.id, rev: 2 }],
    }) });
    expect(dialog().textContent).toContain('截止前没有足够空档');
    expect(dialog().textContent).toContain('14:00–15:45');
    await click(button('返回修改', dialog()));
    expect(field('实验报告', group).checked).toBe(true);
    expect(duration.value).toBe('60');
    await click(field('实验报告', group));
    await click(button('查看预览', dialog()));
    expect(invoke).toHaveBeenLastCalledWith('plan_preview', { input: expect.objectContaining({ tasks: [{ id: block.id, rev: 2 }] }) });
    entries = entries.map((entry) => entry.id === block.id ? { ...entry, rev: 3, title: '另一窗口已更新' } : entry);
    planStale = true;
    await click(button('应用变更', dialog()));
    expect(container.querySelector('dialog')).toBeNull();
    expect(find('[role="alert"]').textContent).toContain('已重新读取');
    expect(find('.schedule-timeline').textContent).toContain('另一窗口已更新');
  });

  it('日程收起时保留标题、地点和冲突提示，原文与编辑跟随同一项展开', async () => {
    entries.push(item({ id: 'entry:manual', kind: 'fixed', title: '手动会议', sourceLabel: '手动安排',
      place: '小会议室', startMs: time(today, '11:30'), endMs: time(today, '12:15'),
      evidence: '周四开会', sourceId: 'meeting' }));
    await render();
    await click(button('今天'));
    const edit = button('编辑安排');
    const row = edit.closest('.schedule-timed-row')!;
    const tools = find('.schedule-event .event-reveal', row);
    expect(tools.contains(edit)).toBe(true);
    expect(find('.time-end.event-reveal', row).textContent).toContain('12:15');
    for (const selector of ['h3', '.schedule-item-meta', '.schedule-conflict-detail']) {
      expect(tools.contains(find(selector, row))).toBe(false);
    }
    await click(find('summary', tools));
    expect(find<HTMLDetailsElement>('details', tools).open).toBe(true);
    await click(button('打开原文', tools));
    expect(onSource).toHaveBeenCalledWith('meeting');
  });

  it('点击编辑手动固定安排，保留当前修订与提醒，经预览确认保存', async () => {
    entries.push(item({ id: 'entry:manual', kind: 'fixed', title: '手动会议', sourceLabel: '手动安排',
      startMs: time(today, '14:00'), endMs: time(today, '14:30'), reminderMin: 15 }));
    await render();
    await click(button('今天'));
    await click(button('编辑安排'));
    expect(field('提前提醒').value).toBe('15');
    await setValue(field('标题'), '项目会议');
    await click(button('查看预览', dialog()));
    expect(invoke).toHaveBeenCalledWith('schedule_preview', { input: expect.objectContaining({
      action: 'edit', id: 'entry:manual', rev: 2, title: '项目会议', reminderMin: 15,
    }) });
    expect(dialog().textContent).toContain('原安排');
    await click(button('确认变更', dialog()));
    expect(find('.schedule-timeline').textContent).toContain('项目会议');
    expect(find('.schedule-timeline').textContent).not.toContain('手动会议');
  });
});
