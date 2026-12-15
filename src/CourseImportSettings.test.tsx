// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { CourseImportSettings } from './CourseImportSettings';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

it('补全时间后预览，任何修改都让旧预览失效，确认只提交最新令牌', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const preview = { startDate: '2026-08-31', endDate: '2026-09-06', existing: 3, count: 1, removed: 2 };
  vi.mocked(invoke).mockResolvedValueOnce({ ...preview, token: 'first' })
    .mockResolvedValueOnce({ ...preview, token: 'second' }).mockResolvedValueOnce(undefined);
  const button = (name: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === name);
  const input = (selector: string) => container.querySelector<HTMLInputElement>(selector)!;
  async function fill(selector: string, value: string) {
    const field = input(selector);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  try {
    await act(async () => root.render(<CourseImportSettings />));
    const file = input('[type=file]');
    Object.defineProperty(file, 'files', { value: [{ name: 'term.csv', size: 100,
      text: async () => '课程名称,星期,开始节数,结束节数,老师,地点,周数\n高数,1,1,1,无,一教,1' }] });
    await act(async () => { file.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(button('预览导入')?.disabled).toBe(true);
    await fill('input[aria-label="第一教学周开始日期"]', '2026-09-07');
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="选择第一教学周开始日期"]')!.click());
    const calendar = document.querySelector<HTMLElement>('.date-popup')!;
    expect(calendar.querySelector<HTMLButtonElement>('[aria-label="2026-09-08"]')!.disabled).toBe(true);
    await act(async () => calendar.querySelector<HTMLButtonElement>('[aria-label="2026-08-31"]')!.click());
    expect(input('[aria-label="第一教学周开始日期"]').value).toBe('2026-08-31');
    await fill('[aria-label=第1节开始]', '08:00');
    await fill('[aria-label=第1节结束]', '08:45');
    await act(async () => button('预览导入')!.click());
    expect(container.textContent).toContain('2 个时段将移除');
    await fill('[aria-label=第1节结束]', '08:50');
    expect(button('确认导入')).toBeUndefined();
    await act(async () => button('预览导入')!.click());
    await act(async () => button('确认导入')!.click());
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(invoke).toHaveBeenLastCalledWith('course_confirm', { token: 'second' });
    expect(container.textContent).toContain('课表已导入日程');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
