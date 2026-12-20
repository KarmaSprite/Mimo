// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setResident } from './resident';
import { saveTeachingTerm } from './teachingWeek';
import { textDocument } from './memoUi';
import { MainWindow, QuickWindow } from './windows';
import { layoutWriter } from './widgetLayout';
import { readRecovery } from './recovery';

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
    if (name === 'activity_summary') return {
      days: [{ day: event.day, completed: 1, recorded: 3, focusMs: 900_000 }], pins: { 'done-1': event.day },
    } as never;
    if (name === 'memo_change') {
      entries = entries.filter((item) => item !== note);
      return { id: note.sourceId, archived: true } as never;
    }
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
  localStorage.clear();
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('G06 悬浮窗', () => {
  it('小窗回切不闪读取，合并唤醒，遮挡通知撤回旧数据并丢弃前次读取', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    await act(async () => root.render(<QuickWindow initialMode="capsule" />));
    const original = vi.mocked(invoke).getMockImplementation()!;
    const pending: Array<() => void> = [];
    vi.mocked(invoke).mockImplementation(async (name, args) => {
      if (name === 'schedule_day') {
        const items = entries;
        await new Promise<void>(resolve => pending.push(resolve));
        return { items } as never;
      }
      return original(name, args);
    });
    const toggle = async (value: boolean) => {
      hidden.mockReturnValue(value);
      await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    };
    await toggle(true);
    await emit('dismiss');
    await toggle(false);
    await act(async () => window.dispatchEvent(new Event('focus')));
    await act(async () => window.dispatchEvent(new Event('pageshow')));
    expect(pending).toHaveLength(1);
    expect(host.textContent).toContain('排练');
    expect(host.textContent).not.toContain('正在读取');
    await toggle(true);
    entries = [{ ...event, title: '忙碌' }];
    await emit('memo-changed', { id: 'm1', rev: 3, masked: true, source: 'main' });
    await toggle(false);
    expect(host.textContent).not.toContain('排练');
    await act(async () => pending[1]());
    await act(async () => pending[0]());
    expect(host.textContent).toContain('忙碌');
    expect(host.textContent).not.toContain('排练');
  });

  it('唤醒风暴合并为一次读取和一次追读，隐藏再显示后丢弃迟到的结果', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    await act(async () => root.render(<QuickWindow initialMode="capsule" />));
    const original = vi.mocked(invoke).getMockImplementation()!;
    let reads = 0;
    let resolve!: () => void;
    vi.mocked(invoke).mockImplementation(async (name, args) => {
      if (name === 'clock_read' && ++reads === 2) {
        await new Promise<void>(done => { resolve = done; });
        return { focus: null, reminders: [] } as never;
      }
      return original(name, args);
    });
    await act(async () => {
      for (let i = 0; i < 60; i++) {
        window.dispatchEvent(new Event('focus'));
        window.dispatchEvent(new Event('pageshow'));
      }
    });
    expect(reads).toBe(2);
    hidden.mockReturnValue(true);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    hidden.mockReturnValue(false);
    state.focus = focus;
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await act(async () => resolve());
    expect(reads).toBe(3);
    expect(host.textContent).toContain('专注中');
  });

  it('小窗首次打开直接显示日程，隐藏时跳过列表读取，恢复后重新获取记录和专注', async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    await act(async () => root.render(<QuickWindow initialMode="capsule" />));
    await act(async () => vi.advanceTimersByTimeAsync(20));
    expect(host.textContent).toContain('排练');
    expect(find<HTMLElement>('.float-body').hidden).toBe(true);
    expect(host.querySelector('.composer')).toBeNull();
    hidden.mockReturnValue(true);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    vi.mocked(invoke).mockClear();
    state.focus = focus;
    entries = [{ ...event, title: '实验报告讨论' }];
    await emit('memo-changed', { id: 'm1', rev: 3, masked: true, source: 'main' });
    await emit('clock-changed');
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    const reads = () => vi.mocked(invoke).mock.calls.map(([name]) => name);
    expect(reads()).not.toContain('memo_list');
    expect(reads()).not.toContain('schedule_day');
    expect(reads()).not.toContain('clock_read');
    hidden.mockReturnValue(false);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await act(async () => vi.advanceTimersByTimeAsync(20));
    expect(reads()).not.toContain('memo_list');
    expect(host.textContent).toContain('实验报告讨论');
    expect(host.textContent).toContain('专注中');
    await emit('float-mode', 'quick');
    await act(async () => vi.advanceTimersByTimeAsync(20));
    expect(reads().filter(name => name === 'memo_list')).toHaveLength(1);
  });

  it('切换到日程时只刷新当天事项，回到备忘时读取列表', async () => {
    vi.useFakeTimers();
    await act(async () => root.render(<MainWindow desktop initialPage="schedule" />));
    await act(async () => vi.advanceTimersByTimeAsync(30));
    const lists = () => vi.mocked(invoke).mock.calls.filter(([name]) => name === 'memo_list');
    expect(lists()).toHaveLength(0);
    expect(invoke).toHaveBeenCalledWith('schedule_day', { day: event.day });
    await emit('open-memo', 'm1');
    await act(async () => vi.advanceTimersByTimeAsync(30));
    expect(lists()).toHaveLength(1);
    await click('今天');
    await emit('memo-changed', { id: 'm1', rev: 3, masked: true, source: 'quick' });
    await act(async () => vi.advanceTimersByTimeAsync(30));
    expect(lists()).toHaveLength(1);
  });

  it('暂时隐藏备忘页保留列表节点和滚动位置，后台遮罩仍立即生效', async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const original = vi.mocked(invoke).getMockImplementation()!;
    let masked = false;
    vi.mocked(invoke).mockImplementation(async (cmd, args) => cmd === 'memo_list'
      ? [{ id: 'm1', rev: 2, title: masked ? '' : '隔离测试文本', plain: '', masked,
        pinned: false, attachments: [], updatedMs: now }] as never : original(cmd, args));
    await act(async () => root.render(<MainWindow desktop initialPage="list" />));
    await act(async () => vi.advanceTimersByTimeAsync(30));
    const list = find<HTMLElement>('.memo-row').closest('ul')!;
    const parent = list.parentElement!;
    parent.scrollTop = 80;
    expect(list.textContent).toContain('隔离测试文本');
    hidden.mockReturnValue(true);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    masked = true;
    await emit('memo-changed', { id: 'm1', rev: 3, masked: true, source: 'quick' });
    await act(async () => vi.advanceTimersByTimeAsync(50));
    expect(list.isConnected).toBe(true);
    expect(list.textContent).not.toContain('隔离测试文本');
    hidden.mockReturnValue(false);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await act(async () => vi.advanceTimersByTimeAsync(50));
    expect(find('.memo-row').closest('ul')).toBe(list);
    expect(parent.scrollTop).toBe(80);
    expect(list.textContent).not.toContain('隔离测试文本');
  });

  it('小窗接收跨窗普通备忘转待办，专注选择器仍能关联完整日程', async () => {
    await act(async () => root.render(<QuickWindow initialMode="capsule" />));
    expect(invoke).toHaveBeenCalledWith('schedule_day', { day: event.day, widgetTaskIds: [] });
    localStorage.setItem('mimo.agenda.v1', JSON.stringify([{ id: 'm1', intent: { kind: 'task' } }]));
    await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: 'mimo.agenda.v1' })); });
    expect(invoke).toHaveBeenCalledWith('schedule_day', { day: event.day, widgetTaskIds: ['m1'] });
    expect(find('.float-note').textContent).toContain('交报告');
    state.focus = focus;
    await emit('clock-changed');
    await click('专注详情');
    expect(invoke).toHaveBeenCalledWith('schedule_day', { day: event.day });
  });

  it('常驻跨夜首次输入按新日期，次日重载恢复后仍按书写日保存', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    await act(async () => root.render(<MainWindow desktop initialPage="schedule" />));
    vi.setSystemTime(now + 86400000);
    const field = find<HTMLTextAreaElement>('.entry textarea');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '明天上班');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => root.render(null));
    vi.setSystemTime(now + 2 * 86400000);
    await act(async () => root.render(<MainWindow desktop initialPage="schedule" />));
    await click('恢复');
    vi.mocked(invoke).mockRejectedValueOnce('storage_unavailable');
    await click('保存');
    const attempts = () => vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'memo_save');
    expect(attempts()[0]?.[1]).toMatchObject({ input: { reference: '2026-12-15', plain: '明天上班' } });
    await act(async () => root.render(null));
    await act(async () => root.render(<MainWindow desktop initialPage="schedule" />));
    await click('恢复');
    vi.mocked(invoke).mockRejectedValueOnce('storage_unavailable');
    await click('保存');
    expect(attempts()[1]?.[1]).toEqual(attempts()[0]?.[1]);
  });

  it('主窗划词进入右侧，保留原草稿，输入法确认不发送，回车成功才切回', async () => {
    const original = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (cmd, args) => {
      if (cmd === 'memo_save') return { id: 'fresh', rev: 1, title: '', plain: '买洗衣液', masked: false, attachments: [] } as never;
      return original(cmd, args);
    });
    await act(async () => root.render(<MainWindow desktop initialPage="schedule" />));
    const field = find<HTMLTextAreaElement>('.agenda-right textarea');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(field, '原来的草稿');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('收起备忘');
    expect(document.activeElement).toBe(find('.day-restore'));
    expect(field.closest('[inert]')).not.toBeNull();
    await click('展开备忘');
    expect(document.activeElement).toBe(find('.day-tools .menu-toggle'));
    expect(field.value).toBe('原来的草稿');
    await click('收起备忘');
    await emit('capture', { kind: 'selected', text: '买洗衣液', captureId: 14 });
    expect(find('.agenda').getAttribute('data-collapsed')).toBe('false');
    expect(field.value).toBe('买洗衣液');
    expect(document.activeElement).toBe(field);
    await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', isComposing: true })); });
    expect(invoke).not.toHaveBeenCalledWith('memo_save', expect.anything());
    await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' })); });
    expect(invoke).toHaveBeenCalledWith('memo_save', expect.objectContaining({ input: expect.objectContaining({ plain: '买洗衣液' }) }));
    expect(invoke).toHaveBeenCalledWith('return_capture', { captureId: 14 });
    expect(field.value).toBe('原来的草稿');
  });

  it.each([true, false])('划词追问先聚焦时间，加入日程或稍后补充时只返回一次，加入 %s', async (add) => {
    const original = vi.mocked(invoke).getMockImplementation()!;
    const plain = '周六晚上上班';
    vi.mocked(invoke).mockImplementation(async (cmd, args) => {
      if (cmd === 'memo_save') return { id: 'job', rev: 1, title: '', plain, reference: '2026-12-14', masked: false, attachments: [] } as never;
      if (cmd === 'schedule_preview') return { token: 'work', conflicts: [] } as never;
      if (cmd === 'schedule_confirm') return { undoId: 'undo', duplicate: false } as never;
      return original(cmd, args);
    });
    await act(async () => root.render(<MainWindow desktop initialPage="schedule" />));
    await emit('capture', { kind: 'selected', text: plain, captureId: 25 });
    await act(async () => find<HTMLButtonElement>('.entry button[type=submit]').click());
    const field = find<HTMLInputElement>('[aria-label="补充时间"]');
    expect(document.activeElement).toBe(field);
    expect(invoke).not.toHaveBeenCalledWith('return_capture', expect.anything());
    if (add) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, '六点到十点');
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await click('加入日程');
      expect(invoke).toHaveBeenCalledWith('schedule_confirm', { token: 'work' });
      await click('关闭');
    } else await click('稍后补充');
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'return_capture')).toHaveLength(1);
  });

  it('划词写入失败后保留正文与原窗口，重试沿用请求编号，取消后可以重新划词', async () => {
    const original = vi.mocked(invoke).getMockImplementation()!;
    const ids: string[] = [];
    vi.mocked(invoke).mockImplementation(async (cmd, args) => {
      if (cmd !== 'memo_save') return original(cmd, args);
      const draft = (args as { input: { requestId: string; plain: string } }).input;
      ids.push(draft.requestId);
      if (ids.length !== 2) throw 'write_failed';
      return { id: 'one', rev: 1, title: '', plain: draft.plain, masked: false, attachments: [] } as never;
    });
    await act(async () => root.render(<MainWindow desktop initialPage="schedule" />));
    const field = find<HTMLTextAreaElement>('.entry textarea');
    await emit('capture', { kind: 'selected', text: '拿快递', captureId: 31 });
    await click('保存');
    await emit('capture', { kind: 'selected', text: '第二次', captureId: 32 });
    expect(field.value).toBe('拿快递');
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'return_capture')).toBe(false);
    await click('重试保存');
    expect(ids[0]).toBeTruthy();
    expect(ids[1]).toBe(ids[0]);
    expect(invoke).toHaveBeenCalledWith('return_capture', { captureId: 31 });
    await emit('capture', { kind: 'selected', text: '第三次', captureId: 33 });
    await click('保存');
    await act(async () => find<HTMLButtonElement>('.capture-label button').click());
    await emit('capture', { kind: 'selected', text: '新草稿', captureId: 34 });
    expect(field.value).toBe('新草稿');
  });

  it('划词草稿含有图片时再次触发快捷键不会冲掉附件或替换返回目标', async () => {
    const original = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (cmd, args) => cmd === 'memo_save'
      ? { id: 'attached', rev: 1, title: '', plain: '买洗衣液', masked: false, attachments: [] } as never : original(cmd, args));
    await act(async () => root.render(<MainWindow desktop initialPage="schedule" />));
    await emit('capture', { kind: 'selected', text: '买洗衣液', captureId: 61 });
    const field = find<HTMLTextAreaElement>('.entry textarea');
    const file = new File(['abc'], 'receipt.png', { type: 'image/png' });
    Object.defineProperty(file, 'arrayBuffer', { value: async () => new Uint8Array([97, 98, 99]).buffer });
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: { files: [file] } });
    await act(async () => { field.dispatchEvent(paste); });
    await emit('capture', { kind: 'selected', text: '另一条选区', captureId: 62 });
    expect(field.value).toBe('买洗衣液');
    expect(find('[aria-label="移除图片 1"]')).toBeTruthy();
    await click('保存');
    expect(invoke).toHaveBeenCalledWith('memo_save', { input: expect.objectContaining({ plain: '买洗衣液', images: ['YWJj'] }) });
    expect(invoke).toHaveBeenCalledWith('return_capture', { captureId: 61 });
  });

  it('空选区不带入内容，粘贴单张图片后可以独立保存并返回', async () => {
    const original = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (cmd, args) => cmd === 'memo_save'
      ? { id: 'photo', rev: 1, title: '', plain: '', masked: false, attachments: [] } as never : original(cmd, args));
    await act(async () => root.render(<MainWindow desktop initialPage="schedule" />));
    await emit('capture', { kind: 'empty', text: '不应显示', captureId: 36 });
    const field = find<HTMLTextAreaElement>('.entry textarea');
    expect(field.value).toBe('');
    expect(find<HTMLButtonElement>('.entry button[type=submit]').disabled).toBe(true);
    const file = new File(['abc'], 'sample.png', { type: 'image/png' });
    Object.defineProperty(file, 'arrayBuffer', { value: async () => new Uint8Array([97, 98, 99]).buffer });
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: { files: [file] } });
    await act(async () => { field.dispatchEvent(paste); });
    expect(document.activeElement).toBe(field);
    await click('保存');
    expect(invoke).toHaveBeenCalledWith('memo_save', { input: expect.objectContaining({ plain: '', images: ['YWJj'], selected: false }) });
    expect(invoke).toHaveBeenCalledWith('return_capture', { captureId: 36 });
  });

  it('固定班次也可触发浮现，小窗标志可一键进入主窗', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 320, 150));
    await act(async () => root.render(<QuickWindow />));
    await emit('float-mode', 'capsule');
    expect(invoke).toHaveBeenCalledWith('float_layout', { height: 150, courseStart: event.startMs });
    expect(host.querySelector('[aria-label="展开日程"]')).toBeNull();
    await click('打开主窗');
    expect(invoke).toHaveBeenCalledWith('open_main');
  });

  it('主窗不再重复提供旧的日程悬浮窗入口', async () => {
    await act(async () => root.render(<MainWindow desktop initialPage="schedule" />));
    expect(host.querySelector('.float-launch')).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith('open_quick');
  });

  it('仅一条长待办时也可以展开阅读并收回', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.matches('.float-read span') ? 360 : 0;
    });
    const title = '整理本周实验数据并发给小组，附上实训楼三楼的设备照片';
    entries = [{ ...note, title }];
    await act(async () => root.render(<QuickWindow initialMode="capsule" />));
    expect(find('.float-fold').getAttribute('title')).toBe('展开查看完整安排');
    await click('展开日程');
    expect(find('.float-read span').textContent).toBe(title);
    await click('收起日程');
    expect(find('.float-fold').getAttribute('aria-expanded')).toBe('false');
  });

  it('只有一项且地点显示不全时仍可展开，并能收回到原日程', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.matches('.float-next .float-summary > span') ? 360 : 0;
    });
    entries = [{ ...event, place: '计算机科学与技术学院南楼 403 多媒体教室' }];
    await act(async () => root.render(<QuickWindow initialMode="capsule" />));
    expect(find('.float-fold').getAttribute('title')).toBe('展开查看完整安排');
    expect(find('.float-fold').textContent).not.toContain('0');
    await click('展开日程');
    expect(find('.float-next .float-summary').textContent).toContain('403 多媒体教室');
    await click('收起日程');
    expect(find('.float-fold').getAttribute('aria-expanded')).toBe('false');
  });

  it('冷启动收起时不挂载空编辑器，第一次唤起仍能接收选区', async () => {
    await act(async () => root.render(<QuickWindow initialMode="capsule" />));
    expect(host.querySelector('.composer')).toBeNull();
    await emit('capture', { kind: 'selected', text: '下周交报告' });
    await emit('float-mode', 'quick');
    const field = find<HTMLTextAreaElement>('.composer-input');
    expect(field.value).toBe('下周交报告');
    expect(document.activeElement).toBe(field);
  });

  it('单列收展保持快记草稿，课程主体直接回主窗，跨窗变更刷新日程', async () => {
    saveTeachingTerm('2026-09-07', '2027-01-24');
    entries.push({ ...event, id: 'later', title: '下一节实验', startMs: now + 7200000, endMs: now + 9000000 });
    await act(async () => root.render(<QuickWindow />));
    await emit('capture', { kind: 'selected', text: '临时选区' });
    const field = find<HTMLTextAreaElement>('textarea');
    await emit('float-mode', 'capsule');
    expect(find('.float-bar').textContent).toContain('第15周');
    expect(find('.float-next').textContent).toContain('13:50');
    expect(find('.float-next').textContent).toContain('合成教室');
    expect(host.querySelector('.course-time')).toBeNull();
    expect(host.querySelector('[aria-label="打开快记"],[aria-label="展开日程和备忘"]')).toBeNull();
    expect(host.querySelector('.float-follow')).toBeNull();
    await click('展开日程');
    expect(find('.float-follow').textContent).toContain('下一节实验');
    expect(find('.float-note').textContent).toContain('交报告');
    expect(find('textarea')).toBe(field);
    expect(field.value).toBe('临时选区');
    await click('收起日程');
    expect(host.querySelector('.float-follow')).toBeNull();
    await act(async () => find<HTMLButtonElement>('.float-next .float-summary').click());
    expect(invoke).toHaveBeenCalledWith('open_main');
    expect(invoke).not.toHaveBeenCalledWith('float_mode', { mode: 'wide' });
    entries = [{ ...event, title: '改期排练' }];
    await emit('schedule-changed');
    expect(find('.float-next').textContent).toContain('改期排练');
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
    await emit('float-mode', 'quick');
    await emit('capture', { kind: 'manual', text: '' });
    expect(document.activeElement).toBe(find('textarea'));
  });

  it('勾选后把焦点交给相邻待办，截止时间和课程使用同一个时区', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    entries = [note, { ...note, id: 'memo:m2', sourceId: 'm2', title: '带水杯', dueMs: now + 60000 }];
    await act(async () => root.render(<QuickWindow />));
    await emit('float-mode', 'capsule');
    expect(find('.float-note small').textContent).toBe('13:21 截止');
    const field = find<HTMLInputElement>('.float-note input');
    field.focus();
    await act(async () => field.click());
    expect(document.activeElement?.getAttribute('aria-label')).toBe('完成并归档 带水杯');
  });

  it('点小窗待办标题只通过原有隐私通道打开对应记录', async () => {
    await act(async () => root.render(<QuickWindow />));
    await emit('float-mode', 'capsule');
    await act(async () => find<HTMLButtonElement>('.float-read').click());
    expect(invoke).toHaveBeenCalledWith('open_main', { memoId: 'm1' });
    expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === 'memo_change')).toHaveLength(0);
  });

  it('勾选待办先核对版本再归档，不会进入快记编辑器', async () => {
    await act(async () => root.render(<QuickWindow />));
    await emit('float-mode', 'capsule');
    await act(async () => find<HTMLInputElement>('.float-note input').click());
    expect(invoke).toHaveBeenCalledWith('memo_get', { id: 'm1', reveal: false });
    expect(invoke).toHaveBeenCalledWith('memo_change', {
      input: { id: 'm1', expectedRevision: 2, action: 'complete', requestId: expect.any(String) },
    });
    expect(host.querySelector('.float-note,.memo-editor')).toBeNull();
  });

  it('当前课优先，间隔待办位于两课之间，收起普通待办并保留所有未安排项的计数', async () => {
    localStorage.setItem('mimo.agenda.v1', JSON.stringify([
      { id: 'm1', slot: { day: event.day, before: event.id, until: now + 240_000 } },
      { id: 'late', slot: { day: event.day, before: 'current', until: now - 240_000 } },
    ]));
    entries = [note, { ...event, kind: 'course', startMs: now + 240_000 },
      { ...event, kind: 'course', title: '高等数学', id: 'current', startMs: now - 240_000, endMs: now + 180_000 },
      ...['late', 'middle', 'last'].map((id) => ({ ...note, id: 'memo:' + id, sourceId: id, title: id })),
    ];
    state = { focus, reminders: [] };
    await act(async () => root.render(<QuickWindow />));
    await emit('float-mode', 'capsule');
    expect(find('.float-focus').textContent).toContain('01:30');
    expect(find('.float-next').textContent).toContain('高等数学');
    expect(find('.course-time').textContent).toBe('03:00');
    expect(find('.float-next + .float-tasks').textContent).toBe('交报告');
    expect(find('.float-tasks + .float-follow').textContent).toContain('排练');
    expect(host.querySelector('[aria-label="未安排待办"]')).toBeNull();
    expect(find('.float-follow time').textContent).toBe('13:24');
    expect(find('.float-fold').textContent).toContain('另有3项');
    await click('展开日程');
    expect(host.querySelectorAll('.float-note[data-missed=true]')).toHaveLength(1);
    expect(host.querySelectorAll('[aria-label="未安排待办"] .float-note')).toHaveLength(3);
  });

  it('有草稿退出时主窗只询问一次，取消保留内容，旧请求不能触发新一轮退出', async () => {
    await act(async () => root.render(<MainWindow desktop initialPage="schedule" />));
    const field = find<HTMLTextAreaElement>('.entry textarea');
    await act(async () => {
      field.focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '交报告');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await emit('prepare-exit', 8);
    expect(invoke).toHaveBeenCalledWith('exit_result', { token: 8, ready: false, dirty: true });
    await emit('exit-drafts', [8, 3]);
    expect(find('[role=alertdialog]').textContent).toContain('主窗口和悬浮窗');
    expect(document.activeElement?.textContent).toBe('暂不退出');
    await act(async () => {
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(invoke).toHaveBeenCalledWith('exit_decision', { token: 8, discard: false });
    expect(field.value).toBe('交报告');
    expect(document.activeElement).toBe(field);
    await emit('prepare-exit', 9);
    await emit('exit-drafts', [8, 3]);
    expect(host.querySelector('[role=alertdialog]')).toBeNull();
    await emit('exit-drafts', [9, 1]);
    await click('放弃并退出');
    expect(invoke).toHaveBeenCalledWith('exit_decision', { token: 9, discard: true });
  });

  it('退出被拒绝时恢复原文字和书写日期', async () => {
    await act(async () => root.render(<MainWindow desktop initialPage="schedule" />));
    const field = find<HTMLTextAreaElement>('.entry textarea');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '明天值班');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const before = readRecovery()!;
    expect(before.text).toBe('明天值班');
    await emit('prepare-exit', 10);
    await emit('exit-drafts', [10, 1]);
    vi.mocked(invoke).mockRejectedValueOnce('exit_failed');
    await click('放弃并退出');
    expect(readRecovery()).toMatchObject({ text: before.text, reference: before.reference });
  });

  it('无草稿直接通过，只有图片的草稿仍需要确认', async () => {
    await act(async () => root.render(<MainWindow desktop initialPage="schedule" />));
    await emit('prepare-exit', 11);
    expect(invoke).toHaveBeenCalledWith('exit_result', { token: 11, ready: true, dirty: false });
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: { files: [new File(['data'], 'sample.png', { type: 'image/png' })] } });
    await act(async () => { find('.entry textarea').dispatchEvent(paste); });
    await emit('prepare-exit', 12);
    expect(invoke).toHaveBeenCalledWith('exit_result', { token: 12, ready: false, dirty: true });
  });

  it('统计慢读期间可以离开，返回后忽略上一次的结果，刷新期间保留正在看的内容', async () => {
    const original = vi.mocked(invoke).getMockImplementation()!;
    const reads: ((value: unknown) => void)[] = [];
    vi.mocked(invoke).mockImplementation((name, args) => {
      if (name !== 'activity_summary') return original(name, args);
      return new Promise<never>(resolve => reads.push(value => resolve(value as never)));
    });
    const summary = (completed: number) => ({
      days: [{ day: event.day, completed, recorded: 3, focusMs: 0 }], pins: {},
    });
    await act(async () => root.render(<MainWindow desktop initialPage="schedule" />));
    await click('统计');
    expect(find('.activity-page').getAttribute('aria-busy')).toBe('true');
    expect(host.querySelector('.activity-totals')).toBeNull();
    await click('今天');
    expect(host.querySelector('.activity-page')).toBeNull();
    await click('统计');
    await act(async () => { reads[1](summary(2)); await vi.dynamicImportSettled(); });
    expect(find('.activity-page').getAttribute('aria-busy')).toBe('false');
    await act(async () => reads[0](summary(1)));
    expect(find('.activity-totals strong').textContent).toBe('2');
    await click('月');
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(find('.activity-totals strong').textContent).toBe('2');
    expect(host.querySelectorAll('.bar-plot button')).toHaveLength(31);
    await act(async () => reads[2](summary(3)));
    expect(find('.activity-totals strong').textContent).toBe('3');
    expect(host.querySelectorAll('.bar-plot button')).toHaveLength(31);
  });

  it('新勋章轻提示支持直接查看与一次关闭，切回后不重播，输入时只标记导航', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    await import('./ActivityPage');
    await act(async () => root.render(<MainWindow desktop initialPage="schedule" />));
    await emit('pins-earned', ['done-1', 'night', 'unknown-code']);
    expect(find('.pin-notice').textContent).toContain('等 2 枚');
    expect(find('.pin-notice .pin-unlock .mimo-medal').getAttribute('data-color')).toBe('true');
    expect(host.querySelectorAll('.pin-notice .pin-sheen')).toHaveLength(1);
    await click('查看新勋章 第一步');
    expect(host.querySelector('.pin-inspect .pin-unlock')).toBeNull();
    expect(find('.pin-inspect').textContent).toContain('累计勾选完成 1 项');
    await act(async () => find<HTMLButtonElement>('dialog button[aria-label="关闭"]').click());
    await click('今天');
    expect(host.querySelector('.pin-notice')).toBeNull();
    const field = find<HTMLTextAreaElement>('.agenda-right textarea');
    await act(async () => field.focus());
    await emit('pins-earned', ['record-10']);
    expect(document.activeElement).toBe(field);
    expect(host.querySelector('.pin-notice')).toBeNull();
    expect(find('.nav-stats').hasAttribute('data-unread')).toBe(true);
    await act(async () => field.blur());
    await emit('pins-earned', ['daily-3']);
    await click('关闭勋章提示');
    expect(host.querySelector('.nav-stats[data-unread]')).toBeNull();
  });

  it('勋章动画只在前台播放，悬停时不消失，收起保留未读标记', async () => {
    vi.useFakeTimers();
    const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    await act(async () => root.render(<MainWindow desktop initialPage="schedule" />));
    await emit('pins-earned', ['night']);
    const tip = find<HTMLElement>('.pin-notice');
    await act(async () => { tip.dispatchEvent(new Event('pointerover', { bubbles: true })); });
    await act(async () => vi.advanceTimersByTimeAsync(6200));
    expect(tip.isConnected).toBe(true);
    expect(tip.hasAttribute('data-leaving')).toBe(false);
    await act(async () => { tip.dispatchEvent(new Event('pointerout', { bubbles: true })); });
    await act(async () => vi.advanceTimersByTimeAsync(5800));
    expect(tip.hasAttribute('data-leaving')).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(host.querySelector('.pin-notice')).toBeNull();
    expect(find('.nav-stats').hasAttribute('data-unread')).toBe(true);
    focused.mockReturnValue(false);
    await emit('pins-earned', ['done-50']);
    focused.mockReturnValue(true);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(host.querySelector('.pin-unlock')).toBeNull();
  });

  it('关闭轻提示仍能看到获章，年到月再定位某天，切换指标保留回顾', async () => {
    localStorage.setItem('mimo.pinNotices.v1', 'off');
    await import('./ActivityPage');
    await act(async () => root.render(<MainWindow desktop initialPage="schedule" />));
    expect(events.has('pins-earned')).toBe(false);
    await click('统计');
    await click('年');
    await click('12月 1 项');
    expect(host.querySelectorAll('.bar-plot button')).toHaveLength(31);
    await click('12月14日 1 项');
    expect(find('.day-recap').textContent).toContain('记录3 条');
    expect(find('.day-recap').textContent).toContain('专注15 分钟');
    await click('记录');
    expect(find('.day-recap').textContent).toContain('完成1 项');
    expect(find('.recap-pins .mimo-medal').getAttribute('data-color')).toBe('true');
    await click('第一步');
    expect(find('.pin-inspect').textContent).toContain('2026.12.14 获得');
    await act(async () => find<HTMLButtonElement>('dialog button[aria-label="关闭"]').click());
    await act(async () => {
      find('button[aria-pressed=true][data-current]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(host.querySelector('.day-recap')).toBeNull();
    expect(find('.pins-heading').textContent).toContain('已获得 1 / 25');
  });

  it('独立统计页加载失败可以重试，空库不展示虚构的勋章和完成数据', async () => {
    await import('./ActivityPage');
    let attempts = 0;
    vi.mocked(invoke).mockImplementation(async (name) => {
      if (name === 'activity_summary') {
        if (!attempts++) throw 'unavailable';
        return { days: [], pins: {} } as never;
      }
      if (name === 'memo_list') return [] as never;
      if (name === 'clock_read') return state as never;
      if (name === 'schedule_day') return { items: [] } as never;
      return undefined as never;
    });
    await act(async () => root.render(<MainWindow desktop initialPage="schedule" />));
    await click('统计');
    expect(find('.activity-page [role=alert]').textContent).toContain('无法读取');
    await click('重试');
    expect(find('.activity-totals strong').textContent).toBe('0');
    expect(find('.pins-heading').textContent).toContain('已获得 0 / 25');
    expect(find('.recent-pin').textContent).toContain('累计勾选完成 1 项待办');
    expect(host.querySelector('.mimo-medal[data-earned=true]')).toBeNull();
  });

  it('日程一次打开一周，选明天再回今天，右栏草稿保留', async () => {
    await act(async () => root.render(<MainWindow desktop initialPage="schedule" />));
    const input = find<HTMLTextAreaElement>('.entry textarea');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '待确认的时间');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => find<HTMLButtonElement>('.nav-schedule').click());
    expect(host.querySelectorAll('.week-day')).toHaveLength(7);
    await act(async () => find<HTMLButtonElement>('.week-day[aria-current=date] + .week-day').click());
    expect(find('#schedule-title').textContent).toBe('明天');
    await act(async () => find<HTMLButtonElement>('.nav-today').click());
    expect(find('#schedule-title').textContent).toBe('今天');
    expect(find<HTMLTextAreaElement>('.entry textarea').value).toBe('待确认的时间');
  });

  it('统计独立导航，能回顾当日完成和勋章，返回时保留未发送的草稿', async () => {
    await import('./ActivityPage');
    await act(async () => root.render(<MainWindow desktop initialPage="schedule" />));
    const input = find<HTMLTextAreaElement>('[aria-label="随手记"]');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '周六晚上上班');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('统计');
    expect(find('.nav-stats').getAttribute('aria-current')).toBe('page');
    expect(host.querySelector('.schedule-view')).toBeNull();
    expect(find('.activity-totals').textContent).toContain('累计完成1 项');
    expect(find('.recent-pin').textContent).toContain('第一步');
    expect(find('.recent-pin').textContent).toContain('2026-12-14');
    expect(find<HTMLDetailsElement>('.week-recap').open).toBe(false);
    expect(find('.activity-totals').textContent).toContain('15 分钟');
    await click('月');
    expect(host.querySelectorAll('.bar-plot button')).toHaveLength(31);
    expect(host.querySelectorAll('.pin-shelf button')).toHaveLength(6);
    expect(host.querySelectorAll('.pin-shelf [data-earned=true]')).toHaveLength(1);
    expect(host.querySelectorAll('.pin-shelf [data-color=true]')).toHaveLength(1);
    expect(host.querySelectorAll('.pin-shelf [data-color=false]')).toHaveLength(5);
    await click('足迹系列，已获得 1 种，共 6 种');
    expect(find('.pin-inspect').textContent).toContain('2026.12.14 获得');
    expect(find('.pin-leaf .mimo-medal').getAttribute('data-color')).toBe('true');
    expect(host.querySelector('.pin-leaf [data-color=false]')).toBeNull();
    await click('重播解锁动画');
    const reveal = find('.pin-preview .pin-unlock');
    await click('重播解锁动画');
    expect(find('.pin-preview .pin-unlock')).not.toBe(reveal);
    await click('下一枚');
    expect(find('.pin-inspect').textContent).toContain('十步成径');
    expect(find('.pin-inspect').textContent).toContain('尚未获得');
    expect(find('.pin-preview').getAttribute('aria-pressed')).toBe('false');
    expect(host.querySelector('.pin-preview .pin-unlock')).toBeNull();
    await click('预览彩色');
    expect(find('.pin-preview').getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('.pin-preview [data-earned=true]')).toBeNull();
    await click('恢复黑白');
    await click('上一枚');
    expect(find('.pin-inspect').textContent).toContain('第一步');
    await act(async () => find<HTMLButtonElement>('.schedule-dialog button[aria-label="关闭"]').click());
    await click('今天');
    expect(find<HTMLTextAreaElement>('[aria-label="随手记"]').value).toBe('周六晚上上班');
  });

  it('每周奖从轻提示直达历史，重复获得不增加种类，方向键在同系列内循环', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    await import('./ActivityPage');
    const original = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (name, args) => {
      if (name !== 'activity_summary') return original(name, args);
      return { days: [], pins: { 'week-focus@2026-11-30': '2026-12-03', 'week-focus@2026-12-07': '2026-12-09' },
        pinTimes: { 'week-focus@2026-12-07': '09:41' } } as never;
    });
    await act(async () => root.render(<MainWindow desktop initialPage="schedule" />));
    await emit('pins-earned', ['week-focus']);
    expect(find('.pin-notice').textContent).toContain('本周达成');
    await click('查看新勋章 静心三日');
    expect(find('.pin-leaf .mimo-medal').getAttribute('data-color')).toBe('true');
    expect(find('.pins-heading').textContent).toContain('已获得 1 / 25');
    expect(find('.pin-receipt button').textContent).toContain('已获得 2 次');
    await act(async () => find<HTMLButtonElement>('.pin-receipt button').click());
    expect([...host.querySelectorAll('.pin-receipt li time')].map(t => t.getAttribute('datetime')))
      .toEqual(['2026-12-09T09:41+08:00', '2026-12-03']);
    for (const title of ['拾光成篇', '五日有成']) {
      await act(async () => {
        find('.pin-preview').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      });
      expect(find('.pin-caption h3').textContent).toBe(title);
      expect(host.querySelector('.pin-receipt ol')).toBeNull();
    }
  });

  it('两节课同日交接，课间可勾选，下一课开始后仅留一份灰色待办，跨日回到主窗', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    localStorage.setItem('mimo.agenda.v1', JSON.stringify([
      { id: 'm1', slot: { day: event.day, before: event.id, until: now + 120_000 } },
    ]));
    entries = [note, { ...event, kind: 'course', startMs: now + 120_000, endMs: now + 600_000 },
      { ...event, kind: 'course', title: '上节课', id: 'earlier', startMs: now - 600_000, endMs: now + 60_000 }];
    await act(async () => root.render(<QuickWindow />));
    await emit('float-mode', 'capsule');
    expect(find('.float-next').textContent).toContain('上节课');
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(find('.float-next').textContent).toContain('排练');
    expect(find('[aria-label="间隔待办"]').textContent).toBe('交报告');
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(host.querySelectorAll('.float-note')).toHaveLength(1);
    expect(find('.float-note[data-missed=true]').textContent).toBe('交报告');
    vi.setSystemTime(now + 86_400_000);
    await act(async () => window.dispatchEvent(new Event('pageshow')));
    expect(host.querySelector('.float-note')).toBeNull();
  });

  it('小窗保持可见且未聚焦时，原生唤醒通知也能直接跨日', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    await act(async () => root.render(<QuickWindow initialMode="capsule" />));
    vi.mocked(invoke).mockClear();
    vi.setSystemTime(now + 86400000);
    entries = [{ ...event, day: '2026-12-15', title: '次日答辩', startMs: now + 86460000, endMs: now + 87000000 }];
    await emit('schedule-changed');
    const reads = vi.mocked(invoke).mock.calls.filter(([name]) => name === 'schedule_day');
    expect(reads).toHaveLength(1);
    expect(reads[0][1]).toMatchObject({ day: '2026-12-15' });
    expect(find('.float-next').textContent).toContain('次日答辩');
    expect(find('.course-time').textContent).toBe('01:00');
  });

  it('跨年隐藏八小时，唤醒后没有昨日课程和过期专注，下一节按新时钟倒计时', async () => {
    vi.useFakeTimers();
    const night = Date.parse('2026-12-31T23:58:00+08:00');
    const morning = night + 8 * 3600_000;
    vi.setSystemTime(night);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    state = { focus, reminders: [] };
    entries = [{ ...event, day: '2026-12-31', startMs: night - 60_000, endMs: night + 60_000 }];
    await act(async () => root.render(<QuickWindow initialMode="capsule" />));
    expect(find('.float-next').textContent).toContain('排练');
    expect(find('.float-focus')).toBeTruthy();
    hidden.mockReturnValue(true);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    vi.mocked(invoke).mockClear();
    vi.setSystemTime(morning);
    state = { focus: null, reminders: [] };
    entries = [{ ...event, day: '2027-01-01', title: '晨读', startMs: morning + 120_000, endMs: morning + 720_000 }];
    await emit('clock-changed');
    await emit('schedule-changed');
    expect(vi.mocked(invoke).mock.calls.filter(([name]) => ['clock_read','schedule_day'].includes(name))).toHaveLength(0);
    hidden.mockReturnValue(false);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pageshow'));
      window.dispatchEvent(new Event('focus'));
    });
    expect(invoke).toHaveBeenCalledWith('schedule_day', expect.objectContaining({ day: '2027-01-01' }));
    expect(host.textContent).not.toContain('排练');
    expect(host.querySelector('.float-focus')).toBeNull();
    expect(find('.float-next').textContent).toContain('晨读');
    expect(find('.course-time').textContent).toBe('02:00');
  });

  it('上课和下课按秒衔接，点击显示已过和剩余，再点或移出三秒复原', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    entries = [{ ...event, kind: 'course', startMs: now + 1000, endMs: now + 720_000 }];
    await act(async () => root.render(<QuickWindow />));
    await emit('float-mode', 'capsule');
    expect(find('.course-time').textContent).toBe('00:01');
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(find('.course-time').textContent).toBe('进行中');
    await click('查看已过和剩余时间');
    expect(find('.course-time').textContent).toContain('剩余 11:59');
    await click('收起时间详情');
    expect(find('.course-time').textContent).toBe('进行中');
    await click('查看已过和剩余时间');
    await act(async () => {
      find('.course-time').dispatchEvent(new MouseEvent('pointerout', { bubbles: true }));
      await vi.advanceTimersByTimeAsync(2999);
    });
    expect(find('.course-time').textContent).toContain('已过 00:02');
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(find('.course-time').textContent).toBe('进行中');
    await act(async () => vi.advanceTimersByTimeAsync(116_000));
    expect(find('.course-time').textContent).toBe('10:00');
  });

  it('保留前两项手动顺序，额外露出被折叠的今日截止事项', async () => {
    entries = ['买洗衣液', '拿快递', '学 Rust', '实验报告', '交作业'].map((title, i) => ({
      ...note, title, id: 'memo:' + i, sourceId: String(i), dueMs: i > 2 ? now + 60_000 : null,
    }));
    await act(async () => root.render(<QuickWindow />));
    await emit('float-mode', 'capsule');
    expect(Array.from(host.querySelectorAll('.float-note span'), (span) => span.textContent)).toEqual(['买洗衣液', '拿快递', '实验报告']);
    expect(find('.float-fold').getAttribute('title')).toBe('另有 2 项，其中 1 项今天截止');
    await click('展开日程');
    expect(host.querySelectorAll('.float-note')).toHaveLength(5);
  });

  it('提前二十分钟浮现，休眠恢复时直接校准，跨越整分不替换数字节点', async () => {
    vi.useFakeTimers();
    const start = Date.parse('2026-12-14T16:00:00+08:00');
    vi.setSystemTime(start - 1_201_000);
    vi.mocked(invoke).mockResolvedValueOnce({ theme: 'dark', countdownMinutes: 20 });
    await act(async () => { await setResident({ countdownMinutes: 20 }); });
    entries = [{ ...event, startMs: start, endMs: start + 90 * 60_000, title: '实验报告讨论' }];
    await act(async () => root.render(<QuickWindow />));
    await emit('float-mode', 'capsule');
    expect(host.querySelector('.course-time')).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    const digits = find('.course-time span');
    expect(digits.textContent).toBe('20:00');
    expect(find('.course-time').getAttribute('aria-label')).toBe('距开始');
    vi.setSystemTime(start - 600_000);
    await act(async () => { window.dispatchEvent(new Event('pageshow')); });
    expect(digits.textContent).toBe('10:00');
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(find('.course-time span')).toBe(digits);
    expect(digits.textContent).toBe('09:59');
    vi.setSystemTime(start + 15 * 60_000);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(find('.course-time').textContent).toBe('进行中');
    await click('查看已过和剩余时间');
    expect(find('.course-detail').textContent).toContain('剩余 75:00');
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(find('.course-time').textContent).toBe('进行中');
  });

  it.each(['260ms', ' .26s '])('时长 %s，连续反向从当前高度折返，Esc 还原焦点，收尾移除退出的行', async (duration) => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const getStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => {
      const style = getStyle(element);
      if (element.classList.contains('float-content')) style.setProperty('--motion-widget', duration);
      return style;
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const open = this.querySelector('[aria-expanded=true]');
      return new DOMRect(0, 0, 320, open ? 166 : 108);
    });
    entries = ['买洗衣液', '拿快递', '交报告', '学 Rust'].map((title, i) =>
      ({ ...note, title, id: 'memo:' + i, sourceId: String(i) }));
    await act(async () => root.render(<QuickWindow />));
    await emit('float-mode', 'capsule');
    const heights = () => vi.mocked(invoke).mock.calls.flatMap(([cmd, args]) =>
      cmd === 'float_layout' ? [(args as { height: number }).height] : []);
    await click('展开日程');
    await act(async () => vi.advanceTimersByTimeAsync(64));
    const turningPoint = heights().at(-1)!;
    expect(turningPoint).toBeGreaterThan(108);
    expect(turningPoint).toBeLessThan(166);
    const last = host.querySelectorAll<HTMLInputElement>('.float-note input')[3];
    await act(async () => {
      last.focus();
      last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(find('.float-fold'));
    expect(last.closest('[inert]')).not.toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(48));
    expect(heights().at(-1)).toBeLessThan(turningPoint);
    expect(heights().at(-1)).toBeGreaterThan(108);
    await click('展开日程');
    await act(async () => vi.advanceTimersByTimeAsync(350));
    expect(heights().at(-1)).toBe(166);
    expect(last.closest('[inert]')).toBeNull();
    await click('收起日程');
    await act(async () => vi.advanceTimersByTimeAsync(350));
    expect(heights().at(-1)).toBe(108);
    expect(host.querySelectorAll('.float-note')).toHaveLength(2);
    expect(invoke).not.toHaveBeenCalledWith('hide_window');
  });

  it('初次绘制晚到时先移动一小步，后续帧连续前进，滚动能立即接手', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return new DOMRect(0, 0, 320, this.querySelector('[aria-expanded=true]') ? 174 : 114);
    });
    entries = ['买洗衣液', '拿快递', '交报告', '学 Rust'].map((title, i) =>
      ({ ...note, title, id: 'memo:' + i, sourceId: String(i) }));
    await act(async () => root.render(<QuickWindow initialMode="capsule" />));
    let draw: FrameRequestCallback | undefined;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
      draw = callback;
      return 1;
    });
    const lastHeight = () => vi.mocked(invoke).mock.calls.flatMap(([cmd, args]) =>
      cmd === 'float_layout' ? [(args as { height: number }).height] : []).at(-1)!;
    await click('展开日程');
    const first = lastHeight();
    expect(first).toBeGreaterThan(114);
    expect(first).toBeLessThan(123);
    // A stalled paint must not stall the HWND. Then give control back to rAF.
    await act(async () => vi.advanceTimersByTimeAsync(64));
    const midway = lastHeight();
    expect(midway).toBeGreaterThan(first);
    expect(midway).toBeLessThan(144);
    await act(async () => draw?.(performance.now() + 16));
    expect(lastHeight()).toBeGreaterThan(midway);
    await act(async () => { find('.float-scroll').dispatchEvent(new WheelEvent('wheel')); });
    expect(lastHeight()).toBe(174);
    await act(async () => vi.advanceTimersByTimeAsync(400));
    expect(lastHeight()).toBe(174);
    expect(find('.float-scroll').hasAttribute('data-moving')).toBe(false);
  });

  it('小窗展开时滚轮优先，立即完成剩余高度并交还滚动', async () => {
    vi.useFakeTimers();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return new DOMRect(0, 0, 320, this.querySelector('[aria-expanded=true]') ? 680 : 108);
    });
    entries = ['买洗衣液', '拿快递', '交报告', '学 Rust'].map((title, i) =>
      ({ ...note, title, id: 'memo:' + i, sourceId: String(i) }));
    await act(async () => root.render(<QuickWindow />));
    await emit('float-mode', 'capsule');
    await click('展开日程');
    await act(async () => vi.advanceTimersByTimeAsync(48));
    const area = find<HTMLElement>('.float-scroll');
    expect(area.hasAttribute('data-moving')).toBe(true);
    await act(async () => { area.dispatchEvent(new WheelEvent('wheel', { deltaY: 35 })); });
    expect(area.hasAttribute('data-moving')).toBe(false);
    await act(async () => vi.advanceTimersByTimeAsync(300));
    const heights = vi.mocked(invoke).mock.calls.flatMap(([name, args]) =>
      name === 'float_layout' ? [(args as {height: number}).height] : []);
    expect(heights.at(-1)).toBe(500);
    expect(heights.filter(height => height === 500)).toHaveLength(1);
  });

  it('收展中途启用减少动态，立刻到位并取消尚未送出的动画', async () => {
    vi.useFakeTimers();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return new DOMRect(0, 0, 320, this.querySelector('[aria-expanded=true]') ? 174 : 114);
    });
    entries = ['买洗衣液', '拿快递', '交报告', '学 Rust'].map((title, i) =>
      ({ ...note, title, id: 'memo:' + i, sourceId: String(i) }));
    await act(async () => root.render(<QuickWindow initialMode="capsule" />));
    await click('展开日程');
    await act(async () => vi.advanceTimersByTimeAsync(96));
    const heights = () => vi.mocked(invoke).mock.calls.flatMap(([cmd, args]) =>
      cmd === 'float_layout' ? [(args as { height: number }).height] : []);
    expect(heights().at(-1)).toBeGreaterThan(114);
    expect(heights().at(-1)).toBeLessThan(174);
    vi.mocked(invoke).mockResolvedValueOnce({ theme: 'dark', reduced: true });
    await act(async () => { await setResident({ reduced: true }); });
    expect(heights().at(-1)).toBe(174);
    await click('收起日程');
    const settled = heights();
    expect(settled.at(-1)).toBe(114);
    await act(async () => vi.advanceTimersByTimeAsync(400));
    expect(heights()).toEqual(settled);
    vi.mocked(invoke).mockResolvedValueOnce({ theme: 'dark', reduced: false });
    await act(async () => { await setResident({ reduced: false }); });
  });

  it('原生层繁忙时只保留最新高度，切到其他模式丢弃未发送帧', async () => {
    const heights: number[] = [];
    const release: (() => void)[] = [];
    const writer = layoutWriter(({ height }) => {
      heights.push(height);
      return new Promise<void>((done) => release.push(done));
    });
    const put = (height: number) => writer.put({ height, courseStart: null }, () => expect.fail());
    put(108);
    put(124);
    put(158);
    put(115);
    expect(heights).toEqual([108]);
    release.shift()!();
    await Promise.resolve();
    expect(heights).toEqual([108, 115]);
    put(166);
    writer.cancel();
    release.shift()!();
    await Promise.resolve();
    expect(heights).toEqual([108, 115]);
  });

  it('开启减少动态时展开直接给出最终高度，长列表仍有上限', async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ theme: 'dark', reduced: true });
    await act(async () => { await setResident({ reduced: true }); });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return new DOMRect(0, 0, 320, this.querySelector('[aria-expanded=true]') ? 834 : 108);
    });
    entries = Array.from({ length: 27 }, (_, i) =>
      ({ ...note, title: '任务' + i, id: 'memo:' + i, sourceId: String(i) }));
    await act(async () => root.render(<QuickWindow />));
    await emit('float-mode', 'capsule');
    await click('展开日程');
    expect(host.querySelectorAll('.float-note')).toHaveLength(27);
    await click('收起日程');
    expect(host.querySelectorAll('.float-note')).toHaveLength(2);
    expect(vi.mocked(invoke).mock.calls.flatMap(([cmd, args]) =>
      cmd === 'float_layout' ? [(args as { height: number }).height] : [])).toEqual([108, 500, 108]);
  });

  it('关闭倒计时仍显示进行中，不影响独立设置的智能浮现', async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ theme: 'dark', countdownMinutes: 0, riseMinutes: 7 });
    await act(async () => { await setResident({ countdownMinutes: 0 }); });
    entries = [{ ...event, kind: 'course', startMs: now + 60_000 }];
    await act(async () => root.render(<QuickWindow />));
    await emit('float-mode', 'capsule');
    expect(host.querySelector('.course-time')).toBeNull();
    entries = [{ ...event, kind: 'course', startMs: now - 60_000, endMs: now + 60_000 }];
    await emit('schedule-changed');
    expect(find('.course-time').textContent).toBe('进行中');
  });

  it('非整分钟下课准时切换下一课，只把内容高度与下次课时间交给原生层', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 320, 175.5));
    entries = [
      { ...event, kind: 'course', title: '英语', startMs: now - 50_000, endMs: now + 2000 },
      { ...event, kind: 'course', id: 'following', title: '数学', startMs: now + 180_000 },
    ];
    await act(async () => root.render(<QuickWindow />));
    await emit('float-mode', 'capsule');
    expect(invoke).toHaveBeenCalledWith('float_layout', { height: 176, courseStart: now + 180_000 });
    expect(find('.float-next strong').textContent).toBe('英语');
    expect(find('.float-follow strong').textContent).toBe('数学');
    const next = find<HTMLButtonElement>('.float-follow .float-summary');
    next.focus();
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(find('.float-next strong').textContent).toBe('数学');
    expect(find('.float-next .float-summary')).toBe(next);
    expect(document.activeElement).toBe(next);
    expect(host.querySelector('.float-follow')).toBeNull();
  });

  it('主窗同步热键状态，只在启用且注册失败时显示冲突', async () => {
    await act(async () => root.render(<MainWindow desktop initialPage="list" />));
    async function update(shortcut: string, paused = false, hotkey = false) {
      const patch = { shortcut, hotkey, paused };
      vi.mocked(invoke).mockResolvedValueOnce({ ...patch, theme: 'dark' });
      await act(async () => { await setResident(patch); });
    }
    await update('Ctrl+Shift+M');
    expect(host.textContent).toContain('快捷键未启用');
    expect(host.querySelector('.quick-launch')).toBeNull();
    await update('');
    expect(host.textContent).not.toContain('快捷键未启用');
    await update('Alt+Q', true);
    expect(host.textContent).not.toContain('快捷键未启用');
    await update('Alt+Q', false, true);
    expect(host.textContent).not.toContain('快捷键未启用');
  });

  it('弹窗内按 Esc 不触发收起快记，拖动仅从非控件区域开始', async () => {
    await act(async () => root.render(<QuickWindow />));
    await emit('float-mode', 'capsule');
    const pointer = (type: string, x = 0, selector = '.float-bar') =>
      find(selector).dispatchEvent(new MouseEvent(type, { bubbles: true, buttons: 1, clientX: x }));
    await act(async () => {
      pointer('pointerdown');
      pointer('pointermove', 3);
      pointer('pointerup');
      pointer('pointermove', 24);
      pointer('pointerdown', 0, '.float-bar button');
      pointer('pointermove', 24);
      pointer('pointerdown');
      window.dispatchEvent(new Event('blur'));
      pointer('pointermove', 16);
      pointer('pointerdown');
      pointer('pointercancel');
      pointer('pointermove', 12);
    });
    expect(invoke).not.toHaveBeenCalledWith('float_drag');
    await act(async () => {
      pointer('pointerdown');
      pointer('pointermove', 6);
      pointer('pointermove', 32);
    });
    expect(vi.mocked(invoke).mock.calls.filter(([name]) => name === 'float_drag')).toHaveLength(1);
    await click('番茄钟和提醒');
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
  it('暂停期间窗口恢复抢先触发读取，延迟读取不能把已暂停的番茄改回运行中', async () => {
    state = { focus, reminders: [] };
    await act(async () => root.render(<QuickWindow />));
    await emit('float-mode', 'capsule');
    const original = vi.mocked(invoke).getMockImplementation()!;
    let finish!: () => void;
    const paused = new Promise<void>((resolve) => { finish = resolve; });
    vi.mocked(invoke).mockImplementation(async (name, args) => {
      if (name === 'clock_action') {
        await paused;
        state = { focus: { ...focus, running: false }, reminders: [] };
        return state as never;
      }
      return original(name, args);
    });
    await click('暂停专注');
    await act(async () => { window.dispatchEvent(new Event('pageshow')); });
    await act(async () => { finish(); await paused; });
    expect(find('.float-focus').textContent).toContain('已暂停');
    expect(vi.mocked(invoke).mock.calls.filter(([name]) => name === 'clock_action')).toHaveLength(1);
  });

  it('收起时直接暂停和继续专注，课程倒计时与专注操作各自独立', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    entries = [{ ...event, kind: 'course', startMs: now + 60_000, endMs: now + 180_000 }];
    state = { focus, reminders: [] };
    await act(async () => root.render(<QuickWindow />));
    await emit('float-mode', 'capsule');
    state = { focus: { ...focus, running: false }, reminders: [] };
    await click('暂停专注');
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(find('.course-time').textContent).toBe('00:59');
    expect(find('.float-focus').textContent).toContain('01:30');
    state = { focus, reminders: [] };
    await click('继续专注');
    expect(find('.quick-window').getAttribute('data-mode')).toBe('capsule');
    expect(invoke).toHaveBeenCalledWith('clock_action', { input: { action: 'resume' } });
  });

  it('小窗原地开停番茄，遇到提醒才展开处理，不会切换正在专注的事项', async () => {
    await act(async () => root.render(<QuickWindow />));
    await emit('float-mode', 'next');
    state = { focus, reminders: [] };
    await click('番茄钟和提醒');
    expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === 'clock_action')).toHaveLength(0);
    await click('开始专注');
    await click('关闭');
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

  it('从非整秒继续专注，到达显示边界时跳秒，归零只请求一次', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    state = { focus: { ...focus, remainingMs: 1250 }, reminders: [] };
    await act(async () => root.render(<QuickWindow initialMode="capsule" />));
    vi.mocked(invoke).mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(249));
    expect(find('.float-focus').textContent).toContain('00:02');
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(find('.float-focus').textContent).toContain('00:01');
    state = { focus: null, reminders: [] };
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(host.querySelector('.float-focus')).toBeNull();
    expect(vi.mocked(invoke).mock.calls.filter(([name]) => name === 'clock_read')).toHaveLength(1);
  });

  it('暂停在非整秒时只显示已用的完整秒，已用与剩余之和仍等于总时长', async () => {
    state = { focus: { ...focus, running: false, elapsedMs: 30_750, remainingMs: 89_250 }, reminders: [] };
    await act(async () => root.render(<QuickWindow initialMode="capsule" />));
    await click('专注详情');
    expect(find('.clock-session').textContent).toContain('已专注 00:30');
    expect(find('.clock-session [role=timer]').textContent).toBe('01:30');
  });

  it('胶囊展开启动独立计时，支持关联事项、暂停、继续、加时与结束，不改任务完成状态', async () => {
    await act(async () => root.render(<QuickWindow />));
    await emit('float-mode', 'capsule');
    await click('番茄钟和提醒');
    expect(invoke).toHaveBeenCalledWith('float_mode', { mode: 'wide' });
    await click('开始专注');
    expect(invoke).toHaveBeenCalledWith('clock_action', { input: { action: 'start', minutes: 25 } });
    await click('时长与事项');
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

  it('专注可直接开始，展开后校验时长，关闭回到原来的小窗', async () => {
    await act(async () => root.render(<QuickWindow />));
    await emit('float-mode', 'capsule');
    await click('番茄钟和提醒');
    expect(find('.clock-face').textContent).toContain('25:00');
    expect(host.querySelector('.clock-fields')).toBeNull();
    await click('时长与事项');
    const field = find<HTMLInputElement>('[aria-label="专注分钟数"]');
    for (const value of ['0', '1441', '15']) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(find<HTMLButtonElement>('.start-focus').disabled).toBe(value !== '15');
    }
    await click('开始专注');
    expect(invoke).toHaveBeenCalledWith('clock_action', { input: { action: 'start', minutes: 15 } });
    await click('关闭');
    expect(find('.quick-window').getAttribute('data-mode')).toBe('capsule');
  });

  it('错过提醒仅在面板汇总，延后和关闭按 ID 操作，遮挡事件清掉标题与关联选项', async () => {
    state = { focus, reminders: [missed] };
    await act(async () => root.render(<MainWindow desktop initialPage="schedule" />));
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
