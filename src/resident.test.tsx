// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ResidentSettings } from './ResidentSettings';
import { applyTheme, setResident, type Resident } from './resident';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true }));

it('跟随系统切换浅深色，关闭玻璃和减少动态互相独立', () => {
  const element = document.createElement('div');
  const prefs = { theme: 'system', glass: false, reduced: true } as Resident;
  applyTheme(prefs, element, false);
  expect(element.dataset.theme).toBe('dark');
  applyTheme(prefs, element, true);
  expect(element.dataset.theme).toBe('light');
  expect(element.dataset.glass).toBe('off');
  expect(element.dataset.motion).toBe('reduced');
  applyTheme({ ...prefs, theme: 'dark' }, element, true);
  expect(element.dataset.theme).toBe('dark');
});

it('冲突提示提供改键选项，真正暂停时不误报冲突', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  const root = createRoot(host);
  const prefs = { theme: 'dark', hotkey: false, shortcut: 'Alt+Q' };
  vi.mocked(invoke).mockResolvedValue(prefs);
  await act(async () => { await setResident({ shortcut: 'Alt+Q' }); root.render(<ResidentSettings />); });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Alt+Q 不可用');
  const shortcut = host.querySelectorAll('select')[1];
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
