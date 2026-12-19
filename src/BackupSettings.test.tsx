// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { BackupSettings } from './BackupSettings';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const fixture = { portable: true, items: [{ id: 'local', createdMs: 1000, sizeBytes: 2048 }] };
let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  root = createRoot(container);
  vi.mocked(invoke).mockReset().mockResolvedValue(fixture);
  await act(async () => { root.render(<BackupSettings />); });
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

async function click(label: string) {
  const button = Array.from(container.querySelectorAll('button')).find((el) => el.textContent === label);
  expect(button).toBeDefined();
  await act(async () => button!.click());
}

it('requires confirmation, then allows cancellation before the next start', async () => {
  expect(container.textContent).toContain('便携版');
  await click('恢复');
  expect(invoke).toHaveBeenCalledTimes(1);
  await click('返回列表');
  await click('恢复');
  vi.mocked(invoke).mockResolvedValueOnce(null).mockResolvedValueOnce({ ...fixture, pending: 'local' });
  await click('确认下次启动恢复');
  expect(invoke).toHaveBeenNthCalledWith(2, 'preferences_sync', {payload: expect.any(String)});
  expect(invoke).toHaveBeenLastCalledWith('backup_restore', { id: 'local' });
  expect(container.textContent).toContain('彻底退出');
  expect([...container.querySelectorAll('button')].some((el) => el.textContent === '立即备份')).toBe(false);
  await click('取消恢复');
  expect(invoke).toHaveBeenLastCalledWith('backup_restore', { id: null });
  expect([...container.querySelectorAll('button')].some((el) => el.textContent === '立即备份')).toBe(true);
});

it('只对通过校验的恢复前副本提供回退，确认前不改变数据', async () => {
  vi.mocked(invoke).mockResolvedValueOnce({ ...fixture, rollback: 'local' });
  await click('重新校验');
  await click('回退');
  expect(container.textContent).toContain('回到上次恢复前');
  expect(invoke).toHaveBeenCalledTimes(2);
  await click('返回列表');
  await click('回退');
  vi.mocked(invoke).mockResolvedValueOnce(null).mockResolvedValueOnce({ ...fixture, pending: 'local' });
  await click('确认下次启动恢复');
  expect(invoke).toHaveBeenLastCalledWith('backup_restore', { id: 'local' });
  expect(container.textContent).toContain('取消恢复');
});

it('keeps the list on write failure and distinguishes recovery failure from success', async () => {
  vi.mocked(invoke).mockResolvedValueOnce(null).mockRejectedValueOnce('snapshot_space');
  await click('立即备份');
  expect(container.textContent).toContain('空间不足');
  expect(container.textContent).toContain('2 KB');
  expect(container.textContent).not.toContain('已创建');
  vi.mocked(invoke).mockResolvedValueOnce({ ...fixture, outcome: 'snapshot_invalid' });
  await click('重新校验');
  expect(container.textContent).toContain('仍使用原库');
});

it('恢复请求指向已损坏的备份时明确提示并能撤销，不误导用户重启', async () => {
  vi.mocked(invoke).mockResolvedValueOnce({ ...fixture, pending: 'missing' });
  await click('重新校验');
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('没有通过校验');
  expect(container.textContent).not.toContain('已安排恢复');
  expect([...container.querySelectorAll('button')].some((el) => el.textContent === '立即备份')).toBe(false);
  await click('取消恢复');
  expect(invoke).toHaveBeenLastCalledWith('backup_restore', { id: null });
  expect([...container.querySelectorAll('button')].some((el) => el.textContent === '立即备份')).toBe(true);
});
