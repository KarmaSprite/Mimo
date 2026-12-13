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
