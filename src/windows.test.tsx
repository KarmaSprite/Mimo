// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Capture } from './desktop';
import { MainWindow, QuickWindow } from './windows';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));

let container: HTMLDivElement;
let root: Root;
const handlers = new Map<string, (payload: unknown) => void>();
const fixture = '明天下午两点答辩。';

function emitCapture(capture: Capture) {
  const handler = handlers.get('capture');
  if (!handler) throw new Error('快记未监听 capture');
  handler(capture);
}

function textarea() {
  const field = container.querySelector('textarea');
  if (!field) throw new Error('找不到输入框');
  return field;
}

function button(label: string) {
  const found = [...container.querySelectorAll('button')].find((item) => item.textContent?.includes(label));
  if (!found) throw new Error(`找不到按钮 ${label}`);
  return found;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.clearAllMocks();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);

  vi.mocked(invoke).mockImplementation(async (command) => (command === 'hotkey_available' ? false : undefined) as never);
  vi.mocked(listen).mockImplementation(async (event, callback) => {
    handlers.set(event, (payload) => callback({ event, id: 0, payload: payload as never }));
    return () => { handlers.delete(event); };
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('快记窗口', () => {
  it('两项监听均就绪后读取缓存选区，收到 dismiss 后清空', async () => {
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === 'quick_ready') {
        expect(handlers.has('dismiss')).toBe(true);
        emitCapture({ kind: 'selected', text: fixture });
      }
      return undefined as never;
    });

    await act(async () => root.render(<QuickWindow />));

    expect(invoke).toHaveBeenCalledExactlyOnceWith('quick_ready');
    expect(vi.mocked(listen).mock.calls.map(([name, , options]) => [name, options])).toEqual([
      ['capture', { target: 'quick' }],
      ['dismiss', { target: 'quick' }],
    ]);
    expect(document.activeElement).toBe(textarea());
    expect(textarea().value).toBe(fixture);

    await act(async () => handlers.get('dismiss')?.(null));
    expect(textarea().value).toBe('');
    expect(listen).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['empty', '没有选中文字'],
    ['unsupported', '请先复制再粘贴'],
    ['protected', '受保护的输入框'],
    ['timeout', '获取选区超时'],
    ['manual', '直接输入'],
  ] as const)('收到 %s 时清空输入并显示对应提示', async (kind, status) => {
    await act(async () => root.render(<QuickWindow />));
    await act(async () => emitCapture({ kind: 'selected', text: fixture }));
    await act(async () => emitCapture({ kind, text: '合成旧文本' }));

    expect(textarea().value).toBe('');
    expect(container.querySelector('[role="status"]')?.textContent).toContain(status);
  });

  it('卸载时清理已注册和仍在等待的监听，不再发送就绪命令', async () => {
    const lateUnlisten = vi.fn();
    let finishRegistration: (() => void) | undefined;
    vi.mocked(listen).mockImplementationOnce(() => new Promise((resolve) => {
      finishRegistration = () => resolve(lateUnlisten);
    }));

    await act(async () => root.render(<QuickWindow />));
    expect(handlers.has('dismiss')).toBe(true);
    expect(invoke).not.toHaveBeenCalledWith('quick_ready');

    await act(async () => root.unmount());
    expect(handlers.size).toBe(0);
    await act(async () => finishRegistration?.());
    expect(lateUnlisten).toHaveBeenCalledTimes(1);
    expect(invoke).not.toHaveBeenCalledWith('quick_ready');
  });

  it('输入法组合期间保留 Esc，普通 Esc 收起快记', async () => {
    await act(async () => root.render(<QuickWindow />));
    await act(async () => {
      textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, isComposing: true }));
    });
    expect(invoke).not.toHaveBeenCalledWith('hide_window');

    await act(async () => {
      textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(invoke).toHaveBeenCalledWith('hide_window');

    await act(async () => button('打开主窗').click());
    expect(invoke).toHaveBeenCalledWith('open_main');
  });
});

describe('主窗口', () => {
  it('空白启动，明确由样例按钮填入，开窗与收起不删除当前文字', async () => {
    await act(async () => root.render(<MainWindow desktop />));
    expect(textarea().value).toBe('');
    expect(container.textContent).toContain('快捷键未启用');

    await act(async () => button('填入样例').click());
    expect(textarea().value).toBe('周五 17:00 前交实验报告。');
    await act(async () => button('打开快记').click());
    await act(async () => button('收起到托盘').click());
    expect(invoke).toHaveBeenCalledWith('open_quick');
    expect(invoke).toHaveBeenCalledWith('hide_window');
    expect(textarea().value).toBe('周五 17:00 前交实验报告。');

    await act(async () => button('清空样例').click());
    expect(textarea().value).toBe('');
  });
});
