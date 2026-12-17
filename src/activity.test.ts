import { expect, it } from 'vitest';
import { emptyDay, periodView, pins } from './activity';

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
  expect(new Set(pins.map(pin => pin.code)).size).toBe(22);
});
