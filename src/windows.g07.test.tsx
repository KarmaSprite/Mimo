// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PreviewPanel } from './Interpretation';
import { defaultProfile, profileKey, readProfile, saveProfile } from './welcomeProfile';
import { MainWindow, QuickWindow } from './windows';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }));

let host: HTMLDivElement;
let root: Root;
let fresh: boolean;
const commands = (name: string) => vi.mocked(invoke).mock.calls.filter(([command]) => command === name);
function find<E extends Element>(selector: string) {
  const element = host.querySelector<E>(selector);
  if (!element) throw new Error('找不到 ' + selector);
  return element;
}
async function click(label: string) {
  const button = [...host.querySelectorAll('button')].find((item) =>
    item.textContent?.trim() === label || item.getAttribute('aria-label') === label);
  if (!button) throw new Error('找不到 ' + label);
  await act(async () => button.click());
}
async function choose(label: string, value: string) {
  const field = [...host.querySelectorAll('label')].find((item) => item.textContent?.startsWith(label))?.querySelector('select');
  if (!field) throw new Error('找不到选项 ' + label);
  await act(async () => {
    field.value = value;
    field.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
async function launch() {
  await act(async () => root.render(<MainWindow desktop />));
}
async function restart() {
  await act(async () => root.unmount());
  root = createRoot(host);
  await launch();
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.removeItem(profileKey);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  fresh = true;
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    if (name === 'first_run') return fresh as never;
    if (name === 'schedule_day') return { items: [] } as never;
    if (name === 'memo_list') return [] as never;
    if (name === 'clock_read') return { focus: null, reminders: [] } as never;
    if (name === 'read_policy') return { mode: 'local', dailyLimit: 0, follow: false, autoAdd: false, used: 0 } as never;
    if (name === 'write_policy') return (args as { input: unknown }).input as never;
    return undefined as never;
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.removeItem(profileKey);
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('G07 首次启动与本地偏好', () => {
  it('Ctrl 加逗号直接切换外观设置，输入法组字时不拦截', async () => {
    await launch();
    await click('跳过');
    const settings = (isComposing = false) => act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', ctrlKey: true, isComposing }));
    });
    await settings(true);
    expect(host.querySelector('.understanding-settings')).toBeNull();
    await settings();
    expect(find<HTMLElement>('#settings-appearance').hidden).toBe(false);
    await settings();
    expect(host.querySelector('.understanding-settings')).toBeNull();
  });

  it('切换设置类别保留导入面板，切换本身不提交课表', async () => {
    await launch();
    await click('跳过');
    await click('设置');
    expect(find<HTMLElement>('#settings-appearance').hidden).toBe(false);
    await click('导入课表');
    const pane = find<HTMLElement>('#settings-courses');
    expect(pane.hidden).toBe(false);
    const source = find<HTMLDetailsElement>('.course-browser');
    source.open = true;
    await click('首页与偏好');
    expect(pane.hidden).toBe(true);
    await click('导入课表');
    expect(find<HTMLDetailsElement>('.course-browser').open).toBe(true);
    expect(commands('course_confirm')).toHaveLength(0);
  });

  it('设置里的退出和托盘共用保存检查', async () => {
    await launch();
    await click('跳过');
    await click('设置');
    await click('彻底退出');
    expect(commands('request_exit')).toHaveLength(1);
    expect(commands('exit_result')).toHaveLength(0);
  });

  it('M52 跳过即写，改首页和身份后重启只打开日程，两种入口都在', async () => {
    await launch();
    await click('跳过');
    expect(document.activeElement).toBe(find('textarea'));
    expect(commands('write_policy')).toHaveLength(0);
    await click('设置');
    await choose('首页', 'schedule');
    await choose('身份', 'student');
    await choose('调整安排的默认时段', 'study');
    await restart();
    expect(host.querySelector('.welcome')).toBeNull();
    expect(host.querySelector('.schedule-view')).not.toBeNull();
    expect(readProfile()).toMatchObject({ home: 'schedule', role: 'student', routine: 'study' });
    expect(commands('first_run')).toHaveLength(1);
    await click('备忘');
    expect(find('textarea')).toBeTruthy();
  });

  it('引导中回退和重新进入保留已选时段，退出前不落盘', async () => {
    await launch();
    await act(async () => find<HTMLInputElement>('.welcome-choices label:nth-child(3) input').click());
    await click('继续');
    await choose('调整安排的默认时段', 'late');
    await click('继续');
    await act(async () => { find('h1').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(find('.welcome-options')).toBeTruthy();
    await click('上一步');
    expect(find<HTMLInputElement>('.welcome-choices label:nth-child(3) input').checked).toBe(true);
    expect(readProfile()).toBeNull();
    await click('继续');
    await click('继续');
    await click('仅在本地使用');
    expect(readProfile()).toMatchObject({ routine: 'late', home: 'schedule' });
    expect(commands('write_policy')).toHaveLength(0);
  });

  it('已有库不显示引导，损坏的本地偏好不阻止启动', async () => {
    fresh = false;
    localStorage.setItem(profileKey, 'invalid');
    await launch();
    expect(host.querySelector('.welcome')).toBeNull();
    expect(host.querySelector('.schedule-view')).not.toBeNull();
    expect(commands('write_policy')).toHaveLength(0);
  });

  it('M26 说明和授权互不依赖，未授权不会写入云策略', async () => {
    await launch();
    await act(async () => find<HTMLInputElement>('.welcome-choices label:nth-child(3) input').click());
    expect(find('.welcome-preview').textContent).toContain('08:00');
    await click('继续');
    await click('继续');
    const [guide, cloud] = host.querySelectorAll<HTMLInputElement>('.welcome-consent input');
    expect(guide.checked || cloud.checked).toBe(false);
    await act(async () => guide.click());
    expect(cloud.checked).toBe(false);
    await click('仅在本地使用');
    expect(readProfile()).toMatchObject({ readGuide: true, role: 'none', home: 'schedule' });
    expect(commands('write_policy')).toHaveLength(0);
    expect(commands('resident_write')).toHaveLength(0);
  });

  it.each([true, false])('手动勾选后是否跳过 %s，只有明确提交才写云授权', async (skip) => {
    await launch();
    await click('继续');
    await click('继续');
    await act(async () => find<HTMLInputElement>('.welcome-consent label:nth-child(2) input').click());
    expect(commands('write_policy')).toHaveLength(0);
    await click(skip ? '跳过' : '授权并开始');
    if (skip) expect(commands('write_policy')).toHaveLength(0);
    else expect(invoke).toHaveBeenCalledWith('write_policy', { input: { mode: 'manual', dailyLimit: 5, autoAdd: false, follow: false } });
    expect(localStorage.getItem(profileKey)).not.toContain('manual');
    expect(document.activeElement).toBe(find('textarea'));
  });

  it('追问方式只调整疑问展示，不提交内容', async () => {
    const review = { question: '合成通知是哪天的？', items: [], results: [], queryDay: null, notice: '', receipt: null };
    saveProfile({ ...defaultProfile, questions: 'quiet' });
    await act(async () => root.render(<PreviewPanel review={review} onSource={() => undefined} />));
    expect(find<HTMLDetailsElement>('details').open).toBe(false);
    await act(async () => { saveProfile({ ...defaultProfile, questions: 'detail' }); });
    expect(find('summary').textContent).toContain('如何补充');
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe('M51 Windows 听写说明', () => {
  it.each(['主窗', '快记'])('%s 仅聚焦输入，离线仍能修改中英混合草稿，回车不发送', async (windowName) => {
    const microphone = vi.fn();
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: microphone } });
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    if (windowName === '主窗') { await launch(); await click('跳过'); }
    else await act(async () => root.render(<QuickWindow />));
    await click('Windows 听写（需联网）');
    const field = find<HTMLTextAreaElement>('textarea');
    expect(document.activeElement).toBe(field);
    expect(find('.voice-help').textContent).toContain('Win + H');
    expect(find('.voice-help').textContent).toContain('离线');
    expect(microphone).not.toHaveBeenCalled();
    for (const text of ['明天下午 3 点复习 Rust', '明天下午 4 点复习 Rust']) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(field, text);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' })); });
    await click('收起听写说明');
    expect(field.value).toBe('明天下午 4 点复习 Rust');
    expect(commands('memo_save')).toHaveLength(0);
    expect(commands('write_policy')).toHaveLength(0);
  });
});
