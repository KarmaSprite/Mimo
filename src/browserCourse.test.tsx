// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { CourseImportSettings } from './CourseImportSettings';
import { parseBrowserTable } from './courseImport';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const table = (cell: string) => '<html><head><meta charset="utf-8"></head><body><!--StartFragment-->' +
  '<table class="kbgrid_table"><tr><th colspan="2">时间</th>' +
  [...'一二三四五六日'].map((day) => '<th>星期' + day + '</th>').join('') +
  '</tr><tr><td rowspan="2">上午</td><td>第1节</td><td rowspan="2">' + cell + '</td>' +
  '<td></td>'.repeat(6) + '</tr><tr><td>2</td>' + '<td></td>'.repeat(6) + '</tr></table><!--EndFragment--></body></html>';
const entry = '<div><span class="title kcmc">高等数学</span><br>' +
  '<span title="节/周">(1-2节)1-15周(单)</span><br><span title="地点">一教 201</span><br>' +
  '<span title="教师">李老师</span><br><span title="教学班">不保存班级名单</span></div>';

describe('从用户浏览器复制的正方课表', () => {
  it('识别带标签的同格多门课与单双周，忽略非课程信息', () => {
    const result = parseBrowserTable(table(entry + entry.replace('高等数学', '物理').replace('单', '双')), '');
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({ title: '高等数学', teacher: '李老师', room: '一教 201', day: 1, startNode: 1, endNode: 2, weeks: '1-15周(单)' });
    expect(result.rows[1].title).toBe('物理');
    expect(result.times.map((t) => t.node)).toEqual([1, 2]);
    expect(result.maxWeek).toBe(15);
    expect(JSON.stringify(result)).not.toContain('不保存班级名单');
  });

  it('识别旧版第几节、周次和普通四行表格', () => {
    const old = table('武术<br>周一第1,2节{第1-16周|双周}<br>甲老师<br>操场').replace('class="kbgrid_table"', 'id="Table1"');
    expect(parseBrowserTable(old, '').rows[0]).toMatchObject({ title: '武术', weeks: '1-16周双周', room: '操场' });
    expect(parseBrowserTable(table('课程<br>乙老师<br>二教<br>1-5、7-11单'), '').maxWeek).toBe(11);
    expect(parseBrowserTable('', '时间\t周一\t周二\t周三\t周四\t周五\n1-2\t数学|教师甲|A201|1-15\t\t\t\t').rows[0].title).toBe('数学');
  });

  it('拒绝不完整、多表、异常周次和有冲突的节次，不加载资源', () => {
    for (const html of [
      table(entry).replace('星期一', '周日'), table(entry) + table(entry), table('<img src="https://example.invalid/">'),
      table(entry.replace('1-15周', '1-54周')), table(entry.replace('1-2节', '2-3节')),
      table('错误课程<br>周二第1,2节{第1-16周}'), table('缺少周数'), table(entry + '<script>bad()</script>'),
      table(entry).replace('<td></td>', ''), table(entry).replace('rowspan="2"', 'rowspan="99"'),
    ]) expect(() => parseBrowserTable(html, '')).toThrow();
    expect(() => parseBrowserTable('', '登录页')).toThrow();
    expect(() => parseBrowserTable('x'.repeat(2097153), '')).toThrow();
  });

  it('只处理主动粘贴，不存网页或自动写入，取消后可重新选择来源', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<CourseImportSettings />));
      const area = container.querySelector('textarea')!;
      const event = new Event('paste', { bubbles: true, cancelable: true });
      const getData = vi.fn(() => table(entry));
      Object.defineProperty(event, 'clipboardData', { value: { getData } });
      await act(async () => { area.dispatchEvent(event); });
      expect(event.defaultPrevented).toBe(true);
      expect(getData).toHaveBeenCalledExactlyOnceWith('text/html');
      expect(container.textContent).toContain('高等数学');
      expect(container.textContent).not.toContain('不保存班级名单');
      expect(invoke).not.toHaveBeenCalled();
      await act(async () => [...container.querySelectorAll('button')].find((b) => b.textContent === '取消导入')!.click());
      expect(container.querySelector('textarea')?.value).toBe('');
      expect(container.querySelector('input[type=file]')).toBeTruthy();
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    }
  });
});
