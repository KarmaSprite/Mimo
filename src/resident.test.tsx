// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ResidentSettings } from './ResidentSettings';
import { applyTheme, setResident, type Resident } from './resident';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true }));

it('悬浮窗默认智能浮现，选择保留置顶和关闭倒计时仅提交对应偏好', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  const root = createRoot(host);
  const prefs = { theme: 'dark', floating: true, floatLayer: 'smart' };
  vi.mocked(invoke).mockResolvedValue(prefs);
  await act(async () => { await setResident({ floating: true }); root.render(<ResidentSettings />); });
  const input = (name: string) => [...host.querySelectorAll('label')].find((node) =>
    node.textContent?.startsWith(name))?.querySelector('input,select') as HTMLInputElement;
  expect(input('悬浮窗显示方式').value).toBe('smart');
  expect(input('提前浮现').value).toBe('10');
  expect(input('浮现后').value).toBe('return');
  const hold = input('浮现后');
  vi.mocked(invoke).mockResolvedValue({ ...prefs, holdAfterRise: true });
  await act(async () => { hold.value = 'keep'; hold.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(invoke).toHaveBeenLastCalledWith('resident_write', { patch: { holdAfterRise: true } });
  vi.mocked(invoke).mockResolvedValue({ ...prefs, countdownMinutes: 0 });
  await act(async () => { input('上课和下课倒计时').click(); });
  expect(invoke).toHaveBeenLastCalledWith('resident_write', { patch: { countdownMinutes: 0 } });
  expect(input('提前显示倒计时')).toBeUndefined();
  const layer = input('悬浮窗显示方式');
  vi.mocked(invoke).mockResolvedValue({ ...prefs, floatLayer: 'desktop' });
  await act(async () => { layer.value = 'desktop'; layer.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(invoke).toHaveBeenLastCalledWith('resident_write', { patch: { floatLayer: 'desktop' } });
  expect(input('浮现后')).toBeUndefined();
  await act(async () => root.unmount());
});

it('跟随系统切换浅深色，关闭玻璃和减少动态互相独立', () => {
  const element = document.createElement('div');
  const prefs = { theme: 'system', glass: false, reduced: true } as Resident;
  applyTheme(prefs, element, false);
  expect(element.dataset.theme).toBe('dark');
  applyTheme(prefs, element, true);
  expect(element.dataset.theme).toBe('light');
  applyTheme({ ...prefs, glass: true, clarity: 100 }, element, true);
  expect(element.dataset.direct).toBe('on');
  applyTheme(prefs, element, true);
  expect(element.dataset.direct).toBe('off');
  expect(element.dataset.glass).toBe('off');
  expect(element.dataset.motion).toBe('reduced');
  applyTheme({ ...prefs, theme: 'dark' }, element, true);
  expect(element.dataset.theme).toBe('dark');
});

it('系统拒绝模糊时使用实色，恢复后仍沿用用户原通透度', () => {
  const element = document.createElement('div');
  const prefs = { glass: true, theme: 'dark', clarity: 80 } as Resident;
  applyTheme({ ...prefs, glassUnavailable: true }, element, false);
  expect(element.dataset.glass).toBe('off');
  applyTheme({ ...prefs, glassUnavailable: false }, element, false);
  expect(element.dataset.glass).toBe('on');
  expect(element.style.getPropertyValue('--clarity')).toBe('0.8');
});

it('冲突提示提供改键选项，真正暂停时不误报冲突', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  const root = createRoot(host);
  const prefs = { theme: 'dark', hotkey: false, shortcut: 'Alt+Q' };
  vi.mocked(invoke).mockResolvedValue(prefs);
  await act(async () => { await setResident({ shortcut: 'Alt+Q' }); root.render(<ResidentSettings />); });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Alt+Q 不可用');
  const shortcut = Array.from(host.querySelectorAll('select')).find(field =>
    field.closest('label')?.textContent?.includes('划词快捷键'))!;
  vi.mocked(invoke).mockResolvedValue({ ...prefs, shortcut: 'Alt+M', hotkey: true });
  await act(async () => { shortcut.value = 'Alt+M'; shortcut.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(invoke).toHaveBeenLastCalledWith('resident_write', { patch: { shortcut: 'Alt+M' } });
  expect(host.querySelector('[role="alert"]')).toBeNull();
  vi.mocked(invoke).mockResolvedValue({ ...prefs, paused: true, manual: true });
  await act(async () => { await setResident({ manual: true }); });
  expect(host.querySelector('[role="alert"]')).toBeNull();
  await act(async () => root.unmount());
});

it('滑杆即时预览，松开时仅提交一次并同步给双窗', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  host.className = 'desktop-shell';
  const root = createRoot(host);
  const prefs = { theme: 'dark', glass: true, clarity: 70 };
  vi.mocked(invoke).mockResolvedValue(prefs);
  await act(async () => { await setResident({ glass: true }); root.render(<ResidentSettings />); });
  vi.mocked(invoke).mockClear().mockResolvedValue({ ...prefs, clarity: 90 });
  const slider = host.querySelector<HTMLInputElement>('input[type=range]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(slider, '90');
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(host.style.getPropertyValue('--clarity')).toBe('0.9');
  expect(invoke).not.toHaveBeenCalled();
  await act(async () => { slider.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith('resident_write', { patch: { clarity: 90 } });
  expect(host.style.getPropertyValue('--clarity')).toBe('');
  expect(document.documentElement.style.getPropertyValue('--clarity')).toBe('0.9');
  await act(async () => root.unmount());
});
