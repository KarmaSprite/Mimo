// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core';
import { expect, it, vi } from 'vitest';
import { syncPrefs } from './portable';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

it('备份等待较早的偏好写入，失败后仍按顺序重试最新偏好', async () => {
  const key = 'mimo.teaching-term.v1';
  let release!: () => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise<void>(done => { release = done; }) as never)
    .mockRejectedValueOnce('busy').mockResolvedValue(null);
  localStorage.setItem(key, '{"term":1}');
  const first = syncPrefs();
  localStorage.setItem(key, '{"term":2}');
  const second = syncPrefs();
  await Promise.resolve();
  expect(invoke).toHaveBeenCalledTimes(1);
  release();
  await first;
  await expect(second).rejects.toBe('busy');
  await syncPrefs();
  expect(invoke).toHaveBeenCalledTimes(3);
  const sent = vi.mocked(invoke).mock.calls.map(([, args]) => JSON.parse((args as {payload:string}).payload)[key]);
  expect(sent).toEqual(['{"term":1}', '{"term":2}', '{"term":2}']);
  localStorage.clear();
});
