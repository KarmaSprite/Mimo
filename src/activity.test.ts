import { expect, it } from 'vitest';
import { collections, emptyDay, periodView, pinHistory, pins, weekProgress } from './activity';

it('按周一开始的周、闰月和自然年分别聚合，同一天可包含多个指标', () => {
  const days = ['2023-12-31', '2024-01-01', '2024-02-28', '2024-02-29', '2024-03-01'].map((day, i) =>
    ({ ...emptyDay, day, recorded: 10, completed: i + 1, focusMs: 1_000 }));
  const feb = periodView('2024-03-01', '月', -1, days, 'completed');
  expect(feb.bars).toHaveLength(29);
  expect(feb.sum).toBe(7);
  const year = periodView('2024-03-01', '年', 0, days, 'recorded');
  expect(year.bars[1].value).toBe(20);
  expect(year.sum).toBe(40);
  const week = periodView('2024-03-01', '周', 0, days, 'focusMs');
  expect(week.start).toBe('2024-02-26');
  expect(week.sum).toBe(3_000);
  expect(week.bars[5].future).toBe(true);
});

it('六个系列各占一个位置，每枚只出现在一个系列里', () => {
  expect(collections).toHaveLength(6);
  expect(pins).toHaveLength(25);
  expect(new Set(collections.flatMap(c => c.pages.map(pin => pin.code))).size).toBe(25);
  expect(collections.find(c => c.name === '时光')?.pages.map(p => p.code)).toEqual(['dawn', 'night', 'return']);
});

it('同类每周勋章按获得日倒序，跨年后按周一重新计数，旧记录保留日期粒度', () => {
  const history = pinHistory({ days: [], pins: {
    'week-done@2026-12-21': '2026-12-26', 'week-done@2026-12-28': '2027-01-01', 'unknown': '2027-01-04',
  }, pinTimes: { 'week-done@2026-12-28': '08:39' } });
  const wins = history.get('week-done')!;
  expect(wins.map(w => [w.day, w.minute])).toEqual([['2027-01-01', '08:39'], ['2026-12-26', undefined]]);
  const [done, focus, record] = collections.find(c => c.name === '每周')!.pages;
  expect(weekProgress(done, '2027-01-03', [], wins)).toEqual({ achieved: true, tally: 5 });
  const days = ['2027-01-03', '2027-01-04', '2027-01-05', '2027-01-06'].map((day, i) =>
    ({ day, focusMs: i === 1 ? 1_499_999 : 1_500_000, completed: 10, recorded: 1 }));
  expect(weekProgress(done, '2027-01-05', days, wins)).toEqual({ achieved: false, tally: 2 });
  expect(weekProgress(focus, '2027-01-05', days, []).tally).toBe(1);
  expect(weekProgress(record, '2027-01-05', days, []).tally).toBe(2);
});
