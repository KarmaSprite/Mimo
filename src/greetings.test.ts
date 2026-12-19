import { expect, it } from 'vitest';
import { stamp } from './dates';
import { greeting } from './Greetings';

it('深夜优先于元旦，按北京时间更新，尊重昵称、简洁模式和关闭设置', () => {
  const at = (time: string) => stamp('2027-01-01', time);
  const prefs = { name: ' 小雨！', show: true, named: true, style: '自然' };
  expect(greeting(at('00:15'), prefs)).toBe('夜深了，小雨。');
  expect(greeting(at('08:00'), prefs)).toBe('新年快乐，小雨。');
  expect(greeting(at('08:59'), { ...prefs, named: false })).toBe('新年快乐。');
  expect(greeting(at('08:59'), { ...prefs, style: '简洁' })).toBe('上午好，小雨。');
  expect(greeting(at('10:59'), { ...prefs, show: false })).toBe('');
});

it('跨午夜仍用晚安问候，到清晨才切换', () => {
  const prefs = { name: '', show: true, named: false, style: '简洁' };
  for (const time of ['23:58', '00:01', '03:59']) {
    expect(greeting(stamp('2026-12-20', time), prefs)).toBe('夜深了。');
  }
  expect(greeting(stamp('2026-12-20', '04:00'), prefs)).toBe('清晨好。');
});
