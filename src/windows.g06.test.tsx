// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setResident } from './resident';
import { textDocument } from './memoUi';
import { MainWindow, QuickWindow } from './windows';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));

let host: HTMLDivElement;
let root: Root;
const events = new Map<string, (payload?: unknown) => void>();
const now = Date.parse('2026-12-14T13:20:00+08:00');
const note = {
  id: 'memo:m1', rev: 2, sourceId: 'm1', sourceRev: 2, day: '', title: '交报告', goalDay: null,
  kind: 'unassigned', bucket: 'action', startMs: null, endMs: null, done: false, conflictWith: [],
};
const event = {
  ...note, id: 'entry:e1', day: '2026-12-14', kind: 'fixed', title: '排练', sourceId: null,
  startMs: now + 1800000, endMs: now + 3600000, place: '合成教室',
};
const focus = { title: '交报告', taskId: note.id, running: true, remainingMs: 90_000, elapsedMs: 30_000, finished: false };
const missed = { id: 'reminder-a', title: '测试提醒', missed: true, dueMs: now - 5000 };
let state: { focus: typeof focus | null; reminders: typeof missed[] };
let entries: unknown[];

function find<E extends Element>(selector: string) {
  const element = host.querySelector<E>(selector);
  if (!element) throw new Error('缺少 ' + selector);
  return element;
}
async function click(label: string) {
  const button = [...host.querySelectorAll('button')].find((item) =>
    item.textContent?.trim() === label || item.getAttribute('aria-label') === label);
  if (!button) throw new Error('缺少按钮 ' + label);
  await act(async () => button.click());
}
async function emit(name: string, payload?: unknown) {
  expect(events.has(name)).toBe(true);
  await act(async () => events.get(name)?.(payload));
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(Date, 'now').mockReturnValue(now);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  state = { focus: null, reminders: [] };
  entries = [note, event];
  vi.mocked(listen).mockImplementation(async (name, callback) => {
    events.set(name, (payload) => callback({ payload: payload as never, event: name, id: 1 }));
    return () => { events.delete(name); };
  });
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === 'float_mode') events.get('float-mode')?.((args as { mode: string }).mode);
    if (name === 'schedule_day') return { items: entries } as never;
    if (name === 'memo_list') return [] as never;
    if (name === 'memo_get') return {
      id: 'm1', rev: 2, title: note.title, plain: '合成材料', body: textDocument('合成材料'),
      masked: false, deletedMs: null, attachments: [],
    } as never;
    if (name === 'clock_read' || name === 'clock_action') return state as never;
    return undefined as never;
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  events.clear();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('G06 悬浮窗', () => {
  it('主窗一步打开下一项小窗，复用悬浮窗且不触发划词或打开快记', async () => {
    await act(async () => root.render(<MainWindow desktop initialPage="schedule" />));
    await click('悬浮窗');
    expect(invoke).toHaveBeenCalledWith('float_mode', { mode: 'next' });
    expect(invoke).not.toHaveBeenCalledWith('float_mode', { mode: 'wide' });
    expect(invoke).not.toHaveBeenCalledWith('open_quick');
  });

  it('胶囊、下一项、双栏、热键共用一个编辑状态，换日与跨窗变更刷新时间轴', async () => {
    await act(async () => root.render(<QuickWindow />));
    await emit('capture', { kind: 'selected', text: '临时选区' });
    const field = find<HTMLTextAreaElement>('textarea');
    await emit('float-mode', 'capsule');
    await click('展开下一项');
    expect(find('.float-next').textContent).toContain('13:50');
    expect(find('.float-next').textContent).toContain('合成教室');
    await click('展开日程和备忘');
    expect(find('.float-now').textContent).toBe('13:20');
    expect(find('.float-note').textContent).toContain('交报告');
    expect(find('textarea')).toBe(field);
    expect(field.value).toBe('临时选区');
    await click('显示下一项');
    expect(find('.quick-window').getAttribute('data-mode')).toBe('next');
    await act(async () => find<HTMLButtonElement>('.float-next .float-summary').click());
    expect(find('.quick-window').getAttribute('data-mode')).toBe('wide');
    expect(field.value).toBe('临时选区');
    await click('后一天');
    expect(invoke).toHaveBeenCalledWith('schedule_day', { day: '2026-12-15' });
    await click('今天');
    entries = [{ ...event, title: '改期排练' }];
    await emit('schedule-changed');
    expect(find('.float-timeline').textContent).toContain('改期排练');
    await emit('float-mode', 'quick');
    expect(host.querySelectorAll('.composer')).toHaveLength(1);
    expect(field.value).toBe('临时选区');
    expect(vi.mocked(invoke).mock.calls.filter(([name]) => name === 'quick_ready')).toHaveLength(1);
  });

  it('再次唤起快记时先关闭旧专注面板，焦点回到快记输入框', async () => {
    await act(async () => root.render(<QuickWindow />));
    await click('番茄钟和提醒');
    expect(host.querySelector('dialog[open]')).not.toBeNull();
    await emit('dismiss');
    expect(host.querySelector('dialog[open]')).toBeNull();
    await emit('float-mode', 'capsule');
    await click('展开下一项');
    await click('打开快记');
    expect(document.activeElement).toBe(find('textarea'));
  });

  it('勾选只改完成状态，单击打开带眼睛的本窗编辑器，打开原文传递 ID', async () => {
    await act(async () => root.render(<QuickWindow />));
    await emit('float-mode', 'wide');
    await act(async () => find<HTMLInputElement>('.float-note input').click());
    expect(invoke).toHaveBeenCalledWith('schedule_note_plan', { id: 'm1', rev: 2, goalDay: null, done: true });
    expect(host.querySelector('.memo-editor')).toBeNull();
    await click('交报告');
    expect(find('.privacy-eye').getAttribute('aria-label')).toBe('开启遮挡');
    await click('打开原文');
    expect(invoke).toHaveBeenCalledWith('open_main', { memoId: 'm1' });
  });

  it('自选热键同步到主窗，主动停用没有冲突提示，免打扰暂停快记', async () => {
    await act(async () => root.render(<MainWindow desktop initialPage="list" />));
    async function update(shortcut: string, paused = false) {
      const patch = { shortcut, hotkey: Boolean(shortcut) && !paused, paused };
      vi.mocked(invoke).mockResolvedValueOnce({ ...patch, theme: 'dark' });
      await act(async () => { await setResident(patch); });
    }
    await update('Ctrl+Shift+M');
    expect(find('.quick-launch kbd').textContent).toBe('Ctrl + Shift + M');
    await update('');
    expect(host.querySelector('.hotkey-warning')).toBeNull();
    await update('Alt+Q', true);
    expect(find<HTMLButtonElement>('.quick-launch').disabled).toBe(true);
    expect(find('.hotkey-warning').textContent).toContain('已暂停快记');
    await update('Alt+Q');
    expect(find<HTMLButtonElement>('.quick-launch').disabled).toBe(false);
  });

  it('弹窗内按 Esc 不触发收起快记，拖动仅从非控件区域开始', async () => {
    await act(async () => root.render(<QuickWindow />));
    await emit('float-mode', 'wide');
    await act(async () => {
      find('.float-bar').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
      find('.float-bar button').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    });
    expect(vi.mocked(invoke).mock.calls.filter(([name]) => name === 'float_drag')).toHaveLength(1);
    await click('添加日程');
    await act(async () => {
      find('dialog').dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
    });
    expect(invoke).not.toHaveBeenCalledWith('hide_window');
  });

  it('主窗通过原文事件打开指定备忘且仅请求脱敏版本', async () => {
    await act(async () => root.render(<MainWindow desktop initialPage="list" />));
    await emit('open-memo', 'm1');
    expect(invoke).toHaveBeenCalledWith('memo_get', { id: 'm1', reveal: false });
    expect(find<HTMLInputElement>('.title-input').value).toBe('交报告');
  });
});

describe('G06 番茄钟和提醒', () => {
  it('小窗原地开停番茄，遇到提醒才展开处理，不会切换正在专注的事项', async () => {
    await act(async () => root.render(<QuickWindow />));
    await emit('float-mode', 'next');
    state = { focus, reminders: [] };
    await click('开始 25 分钟专注');
    expect(invoke).toHaveBeenCalledWith('clock_action', { input: { action: 'start', minutes: 25 } });
    state = { focus: { ...focus, running: false }, reminders: [] };
    await click('暂停专注');
    state = { focus, reminders: [] };
    await click('继续专注');
    for (const action of ['pause', 'resume']) {
      expect(invoke).toHaveBeenCalledWith('clock_action', { input: { action } });
    }
    expect(find('.quick-window').getAttribute('data-mode')).toBe('next');
    state = { focus, reminders: [missed] };
    await emit('clock-changed');
    await click('番茄钟和提醒，1 条待处理');
    expect(find('.quick-window').getAttribute('data-mode')).toBe('wide');
    expect(find('dialog[open]').textContent).toContain('测试提醒');
  });

  it('胶囊展开启动独立计时，支持关联事项、暂停、继续、加时与结束，不改任务完成状态', async () => {
    await act(async () => root.render(<QuickWindow />));
    await emit('float-mode', 'capsule');
    await click('番茄钟和提醒');
    expect(invoke).toHaveBeenCalledWith('float_mode', { mode: 'wide' });
    await click('开始专注');
    expect(invoke).toHaveBeenCalledWith('clock_action', { input: { action: 'start', minutes: 25 } });
    const select = find<HTMLSelectElement>('.clock-setup select');
    await act(async () => {
      select.value = note.id;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    state = { focus, reminders: [] };
    await click('开始专注');
    expect(invoke).toHaveBeenCalledWith('clock_action', { input: { action: 'start', minutes: 25, taskId: note.id } });
    expect(find('[role="timer"]').textContent).toBe('01:30');
    state = { ...state, focus: { ...focus, running: false } };
    await click('暂停');
    state = { ...state, focus };
    await click('继续');
    await click('加时 5 分钟');
    await click('结束');
    for (const action of ['pause', 'resume', 'extend', 'stop']) {
      expect(invoke).toHaveBeenCalledWith('clock_action', { input: expect.objectContaining({ action }) });
    }
    state = { ...state, focus: { ...focus, running: false, finished: true, remainingMs: 0 } };
    await emit('clock-changed');
    expect(host.textContent).toContain('本轮已结束');
    expect(invoke).not.toHaveBeenCalledWith('schedule_note_plan', expect.anything());
  });

  it('错过提醒仅在面板汇总，延后和关闭按 ID 操作，遮挡事件清掉标题与关联选项', async () => {
    state = { focus, reminders: [missed] };
    await act(async () => root.render(<MainWindow desktop initialPage="list" />));
    expect(host.textContent).not.toContain(missed.title);
    await click('番茄钟和提醒，1 条待处理');
    expect(host.textContent).toContain('错过 1 条');
    await click('延后 5 分钟');
    expect(invoke).toHaveBeenCalledWith('clock_action', { input: { action: 'snooze', id: missed.id, minutes: 5 } });
    await click('知道了');
    expect(invoke).toHaveBeenCalledWith('clock_action', { input: { action: 'dismiss', id: missed.id } });
    state = { focus: null, reminders: [] };
    entries = [];
    await emit('memo-changed', { id: 'm1', rev: 3, masked: true, source: 'quick' });
    expect(host.textContent).not.toContain(note.title);
    expect(host.textContent).not.toContain(missed.title);
  });
});
