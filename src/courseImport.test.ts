import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { confirmCourseImport, parseCourseFile, parseWeeks, previewCourseImport } from './courseImport';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const csv = ['课程名称,星期,开始节数,结束节数,老师,地点,周数',
  '高等数学,1,1,2,小明,逸夫楼201,"1-5、7-11单、12-16双"',
  '线性代数,2,3,4,小红,理工楼110,2、5、8'].join('\n');

describe('本地课表文件适配', () => {
  beforeEach(() => vi.resetAllMocks());

  it('拆出 CSV 的单双周、中文顿号和引用字段', () => {
    const result = parseCourseFile('term.csv', csv);
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({ title: '高等数学', day: 1, startNode: 1, endNode: 2 });
    expect(parseWeeks(result.rows[0].weeks)).toEqual([
      { startWeek: 1, endWeek: 5, type: 0 },
      { startWeek: 7, endWeek: 11, type: 1 },
      { startWeek: 12, endWeek: 16, type: 2 },
    ]);
    expect(result.maxWeek).toBe(16);
  });

  it('展开 HTML 的 rowspan，不插入原始 HTML，也拒绝脚本和外链', () => {
    const html = '<table><tr><th>节次</th><th>星期一</th><th>星期二</th></tr>' +
      '<tr><td>第1-2节</td><td rowspan="2">高数<br>小明<br>逸夫楼201<br>1-16</td><td></td></tr>' +
      '<tr><td>2</td><td></td></tr></table>';
    const result = parseCourseFile('saved.html', html);
    expect(result.rows[0]).toMatchObject({ title: '高数', day: 1, startNode: 1, endNode: 2, teacher: '小明', room: '逸夫楼201' });
    expect(() => parseCourseFile('saved.html', '<script>alert(1)</script>')).toThrow(/静态课表/);
    expect(() => parseCourseFile('saved.html', '<img src="https://x.invalid/a">')).toThrow(/静态课表/);
  });

  it('解析 WakeUp 五行并把周二开学日回退到周一', () => {
    const source = [
      JSON.stringify({ id: 1, name: '默认', courseLen: 45, theBreakLen: 10, sameLen: true, sameBreakLen: true }),
      JSON.stringify([{ node: 1, startTime: '08:00', endTime: '08:45', timeTable: 1 }]),
      JSON.stringify({ id: 1, timeTable: 1, tableName: '我的课表', startDate: '2026-9-1', maxWeek: 20 }),
      JSON.stringify([{ id: 7, courseName: '高数', tableId: 1 }]),
      JSON.stringify([{ id: 7, tableId: 1, day: 2, startNode: 1, step: 1, startWeek: 1, endWeek: 1, type: 0, ownTime: false }]),
    ].join('\n');
    expect(parseCourseFile('x.wakeup_schedule', source).startDate).toBe('2026-08-31');
  });

  it('预览 token 单次使用，后端错误转成无隐私中文提示', async () => {
    vi.mocked(invoke).mockRejectedValueOnce('stale_revision');
    await expect(previewCourseImport({
      startDate: '2026-08-31', maxWeek: 16, times: [{ node: 1, startTime: '08:00', endTime: '08:45' }],
      rows: [{ title: '高数', day: 1, startNode: 1, endNode: 1, teacher: '', room: '', weeks: '1-16', startTime: '', endTime: '' }],
    })).rejects.toThrow('日程已更改或预览已过期');
    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    await confirmCourseImport('safe-token');
    expect(invoke).toHaveBeenCalledWith('course_confirm', { token: 'safe-token' });
  });
});
