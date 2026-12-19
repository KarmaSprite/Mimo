// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { Choice } from './Choice';
import { teachingWeek } from './teachingWeek';

it('跨年教学周按周一起算，学期外不显示', () => {
  const raw = JSON.stringify({ startDate: '2026-09-07', endDate: '2027-01-24' });
  expect(teachingWeek('2026-09-06', raw)).toBeNull();
  expect(teachingWeek('2026-09-07', raw)).toBe(1);
  expect(teachingWeek('2026-12-14', raw)).toBe(15);
  expect(teachingWeek('2027-01-24', raw)).toBe(20);
  expect(teachingWeek('2027-01-25', raw)).toBeNull();
  expect(teachingWeek('2026-09-07', 'bad')).toBeNull();
});

it('选择菜单支持键盘、取消、禁用项和点选，不会触发表单提交', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const changed = vi.fn();
  const submitted = vi.fn();
  try {
    await act(async () => root.render(<form onSubmit={submitted}><label>显示层级
      <Choice value="desk" onChange={(e) => changed(e.target.value)}>
        <option value="desk">桌面</option><option value="off" disabled>停用</option><option value="pin">置顶</option>
      </Choice>
    </label></form>));
    const button = host.querySelector('button')!;
    const position = vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(120, 100, 182, 34));
    expect(host.querySelector('select')?.hidden).toBe(true);
    const key = (key: string) => act(async () => { button.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key })); });
    await key('Enter');
    const menu = document.querySelector<HTMLElement>('[role=listbox]')!;
    expect(menu.style.top).toBe('139px');
    position.mockReturnValue(new DOMRect(120, window.innerHeight - 60, 182, 34));
    window.dispatchEvent(new Event('resize'));
    expect(menu.style.top).toBe(window.innerHeight - 60 - 5 - (3 * 34 + 12) + 'px');
    await key('Escape');
    await key('End');
    const active = () => document.getElementById(button.getAttribute('aria-activedescendant')!)?.textContent;
    expect(active()).toBe('置顶');
    await key('桌');
    expect(active()).toBe('桌面');
    await key('Escape');
    expect(changed).not.toHaveBeenCalled();
    await act(async () => button.click());
    await key('ArrowDown');
    await key('Enter');
    expect(changed).toHaveBeenCalledWith('pin');
    expect(document.activeElement).toBe(button);
    await act(async () => button.click());
    await act(async () => document.querySelectorAll<HTMLElement>('[role=option]')[2].click());
    expect(changed).toHaveBeenCalledTimes(2);
    expect(submitted).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
