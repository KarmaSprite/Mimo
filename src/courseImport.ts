import { invoke } from '@tauri-apps/api/core';

export interface CourseTime { node: number; startTime: string; endTime: string }
export interface CourseRow {
  title: string; day: number; startNode: number; endNode: number;
  teacher: string; room: string; weeks: string; startTime: string; endTime: string;
}
export interface CourseDraft { startDate: string; maxWeek: number; times: CourseTime[]; rows: CourseRow[] }
export interface CoursePreview {
  token: string; startDate: string; endDate: string; existing: number; count: number; removed: number;
}
interface WeekRange { startWeek: number; endWeek: number; type: 0 | 1 | 2 }

const badWeek = '请检查周数，可用 1-5、7-11单、12-16双，范围为第 1 至 53 周。';
const badRow = '请检查课程名称、星期和节次。星期为 1 至 7 的数字，节次为 1 至 32 的数字。';
const badTime = '请补全所用节次或单课的起止时间，按 08:00 这样的格式填写。';
const badBackup = 'WakeUp 课表格式不完整，请选择五行 JSON 的课表文件。';
const badHtml = '没有找到完整的课表。请检查星期表头、节次行和单元格中的周数。';

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

function integer(n: unknown, max: number, message = badRow): number {
  check(typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= max, message);
  return n;
}

function numeric(s: string, max: number) {
  check(/^\d{1,2}$/.test(s), badRow);
  return integer(Number(s), max);
}

export function parseWeeks(text: string): WeekRange[] {
  check(text.length <= 512 && !!text.trim(), badWeek);
  const clean = text.normalize('NFKC').trim().replace(/[()[\]【】]/g, '').replace(/周/g, '')
    .replace(/\s*[-~–—]\s*/g, '-').replace(/\s+([单双])/g, '$1');
  const ranges = clean.split(/[、,;\s]+/).map((part): WeekRange => {
    const match = /^(\d{1,2})(?:-(\d{1,2}))?([单双]?)$/.exec(part);
    check(match, badWeek);
    const startWeek = integer(+match[1], 53, badWeek);
    const endWeek = integer(+(match[2] || match[1]), 53, badWeek);
    const type = match[3] === '单' ? 1 : match[3] === '双' ? 2 : 0;
    check(endWeek >= startWeek && (endWeek > startWeek || !type || startWeek % 2 === type % 2), badWeek);
    return { startWeek, endWeek, type };
  });
  check(ranges.length <= 53, badWeek);
  return ranges;
}

function cleanField(value: unknown) {
  check(value == null || typeof value === 'string', badRow);
  const text = value?.trim() ?? '';
  check(text.length <= 200 && !/[\r\n\t]/.test(text), badRow);
  return text === '无' ? '' : text;
}

function row(title: unknown, day: number, startNode: number, endNode: number, teacher: unknown, room: unknown, weeks: string): CourseRow {
  const name = cleanField(title);
  check(name && startNode <= endNode, badRow);
  return { title: name, day, startNode, endNode, teacher: cleanField(teacher), room: cleanField(room), weeks, startTime: '', endTime: '' };
}

function parseCsv(text: string) {
  const rows: CourseRow[] = [];
  const bad = 'CSV 请按课程名称、星期、开始节数、结束节数、老师、地点、周数七列填写。';
  let fields: string[] = [];
  let value = '';
  let quoted = false;
  let endedQuote = false;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i] ?? '\n';
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { value += '"'; i++; }
      else if (c === '"') { quoted = false; endedQuote = true; }
      else value += c;
    } else if (c === ',' || c === '\n') {
      fields.push(value.trim());
      check(fields.length <= 7, bad);
      value = '';
      endedQuote = false;
      if (c === '\n') {
        const [title, day, start, end, teacher, room, weeks] = fields;
        if (fields.some(Boolean) && !(rows.length === 0 && fields.join(',') === '课程名称,星期,开始节数,结束节数,老师,地点,周数')) {
          check(fields.length === 7, bad);
          rows.push(row(title, numeric(day, 7), numeric(start, 32), numeric(end, 32), teacher, room, weeks));
          check(rows.length <= 500, '每次最多导入 500 条课程记录。');
        }
        fields = [];
      }
    } else if (c === '"') {
      check(!endedQuote && value === '', bad);
      quoted = true;
    } else {
      check(!endedQuote || c === ' ', bad);
      value += c;
    }
    check(value.length <= 512, bad);
  }
  check(!quoted, bad);
  return rows;
}

function monday(date: unknown) {
  check(typeof date === 'string' && /^\d{4}-\d{1,2}-\d{1,2}$/.test(date), badBackup);
  const [year, month, day] = date.split('-').map(Number);
  const d = new Date(Date.UTC(year, month - 1, day));
  check(d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day, badBackup);
  d.setUTCDate(day - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

function record(value: unknown): Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value), badBackup);
  return value as Record<string, unknown>;
}

function validTime(value: unknown): value is string {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function wakeUp(text: string): CourseDraft {
  const lines = text.trim().split('\n');
  check(lines.length === 5, badBackup);
  let parsed: unknown[];
  try { parsed = lines.map((line): unknown => JSON.parse(line)); }
  catch { throw new Error(badBackup); }
  const [template, periods, table, bases, details] = parsed;
  const term = record(table);
  const tableId = integer(term.id, Number.MAX_SAFE_INTEGER, badBackup);
  const timeId = integer(record(template).id, Number.MAX_SAFE_INTEGER, badBackup);
  check(term.timeTable === timeId && Array.isArray(periods) && Array.isArray(bases) && Array.isArray(details), badBackup);
  check(periods.length <= 32 && bases.length <= 500 && details.length <= 500, badBackup);
  const maxWeek = integer(term.maxWeek, 53, badBackup);
  const times = periods.map((value: unknown) => {
    const { node, startTime, endTime, timeTable } = record(value);
    check(timeTable === timeId && validTime(startTime) && validTime(endTime) && startTime < endTime, badBackup);
    return { node: integer(node, 32), startTime, endTime };
  });
  check(new Set(times.map((t) => t.node)).size === times.length, badBackup);
  const names = new Map<number, string>();
  for (const item of bases) {
    const base = record(item);
    const id = integer(base.id, Number.MAX_SAFE_INTEGER, badBackup);
    check(base.tableId === tableId && !names.has(id), badBackup);
    names.set(id, cleanField(base.courseName));
  }
  const rows = details.map((value: unknown) => {
    const d = record(value);
    check(d.tableId === tableId && (d.type === 0 || d.type === 1 || d.type === 2), badBackup);
    const first = integer(d.startWeek, maxWeek, badWeek);
    const last = integer(d.endWeek, maxWeek, badWeek);
    const weeks = first + '-' + last + ['', '单', '双'][d.type];
    const start = integer(d.startNode, 32);
    const end = integer(start + integer(d.step, 32) - 1, 32);
    const result = row(names.get(integer(d.id, Number.MAX_SAFE_INTEGER)), integer(d.day, 7), start, end, d.teacher, d.room, weeks);
    check(d.ownTime == null || typeof d.ownTime === 'boolean', badBackup);
    if (d.ownTime) {
      check(validTime(d.startTime) && validTime(d.endTime) && d.startTime < d.endTime, badTime);
      result.startTime = d.startTime;
      result.endTime = d.endTime;
    }
    return result;
  });
  return { startDate: monday(term.startDate), maxWeek, times, rows };
}

interface Cell { text: string; height: number; width: number; origin: number }
const unsafeHtml = '请提供只含静态课表的 HTML。文件中不能有脚本、外部资源或交互控件。';

function unescapeText(s: string) {
  const names: Record<string, string> = { nbsp: ' ', lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
  return s.replace(/&(nbsp|lt|gt|amp|quot|apos|#\d{1,7}|#x[0-9a-f]{1,6});/gi, (_, raw: string) => {
    const key = raw.toLowerCase();
    if (key in names) return names[key];
    const n = key[1] === 'x' ? parseInt(key.slice(2), 16) : +key.slice(1);
    check(n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff), badHtml);
    return String.fromCodePoint(n);
  });
}

function attributes(source: string) {
  const attrs = new Map<string, string>();
  const attr = /\s+([a-zA-Z][\w:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/y;
  let offset = 0;
  while (source.slice(offset).trim()) {
    attr.lastIndex = offset;
    const match = attr.exec(source);
    check(match, badHtml);
    const name = match[1].toLowerCase();
    const value = unescapeText(match[2] ?? match[3] ?? match[4] ?? '');
    check(/^(?:class|id|style|rowspan|colspan|align|valign|title|height|width|lang|charset|border|cellspacing|cellpadding|bgcolor|color|size|face|scope|dir|nowrap|role|aria-[\w-]+|data-[\w-]+)$/.test(name), unsafeHtml);
    check(!attrs.has(name) && !/(?:url\s*\(|@import|expression\s*\(|javascript:|https?:|file:|\\)/i.test(value), unsafeHtml);
    attrs.set(name, value);
    offset = attr.lastIndex;
  }
  return attrs;
}

// This is a text scanner, never an HTML document. No browser parser, resource
// loading, live nodes or HTML insertion are involved, even on malformed input.
function tables(html: string) {
  const result: Cell[][][] = [];
  let grid: Cell[][] | undefined;
  let r = -1;
  let c = 0;
  let inRow = false;
  let current: Cell | undefined;
  let offset = 0;
  const token = /<!--[\s\S]*?-->|<!doctype\s+html\s*>|<[^<>]*>|[^<]+/iy;
  while (offset < html.length) {
    token.lastIndex = offset;
    const match = token.exec(html);
    check(match, badHtml);
    offset = token.lastIndex;
    const raw = match[0];
    if (raw.startsWith('<!')) continue;
    if (!raw.startsWith('<')) {
      if (current) {
        current.text += unescapeText(raw.replace(/\s+/g, ' '));
        check(current.text.length <= 4096, badHtml);
      }
      continue;
    }
    const tag = /^<(\/?)([a-zA-Z][\w-]*)([^<>]*?)\/?>$/.exec(raw);
    check(tag && raw.length <= 4096, badHtml);
    const name = tag[2].toLowerCase();
    const close = !!tag[1];
    check(/^(?:html|head|title|meta|body|div|p|span|font|b|strong|em|i|small|section|center|h[1-6]|table|caption|colgroup|col|tbody|thead|tfoot|tr|td|th|br)$/.test(name), unsafeHtml);
    const attrs = attributes(tag[3]);
    if (name === 'table') {
      if (close) {
        check(grid && !inRow && !current, badHtml);
        result.push(grid);
        grid = undefined;
      } else {
        check(!grid && result.length < 32, badHtml);
        grid = [];
        r = -1;
      }
    } else if (name === 'tr') {
      check(grid && !current && close === inRow, badHtml);
      inRow = !close;
      if (!close) {
        check(++r < 256, badHtml);
        grid[r] ??= [];
        c = 0;
      }
    } else if (name === 'td' || name === 'th') {
      check(grid && inRow && close === !!current, badHtml);
      if (close) current = undefined;
      else {
        const span = (key: string) => {
          const value = attrs.get(key) ?? '1';
          check(/^[1-9]\d?$/.test(value) && +value <= 32, badHtml);
          return +value;
        };
        const height = span('rowspan');
        const width = span('colspan');
        while (grid[r][c]) c++;
        check(c + width <= 64 && r + height <= 256, badHtml);
        current = { text: '', height, width, origin: r };
        for (let y = r; y < r + height; y++) {
          grid[y] ??= [];
          for (let x = c; x < c + width; x++) {
            check(!grid[y][x], badHtml);
            grid[y][x] = current;
          }
        }
        c += width;
      }
    } else if (current && ((!close && name === 'br') || (close && (name === 'div' || name === 'p')))) {
      current.text += '\n';
    }
  }
  check(!grid, badHtml);
  return result;
}

function weekday(text: string) {
  const match = /^(?:星期|周)([一二三四五六日天])$/.exec(text.trim());
  return match ? Math.min(7, '一二三四五六日天'.indexOf(match[1]) + 1) : 0;
}

function parseHtml(text: string) {
  const rows: CourseRow[] = [];
  let found = false;
  for (const grid of tables(text)) {
    const h = grid.findIndex((cells) => cells.some((cell) => weekday(cell.text)));
    if (h < 0) continue;
    check(!found, '文件中有多张课表，请每次只导入一张。');
    found = true;
    const days = grid[h].map((cell) => weekday(cell.text));
    const first = days.findIndex(Boolean);
    const headings = days.filter(Boolean);
    check(first > 0 && headings.length === new Set(headings).size, badHtml);
    for (let y = h + 1; y < grid.length; y++) {
      const cells = grid[y];
      for (let x = first; x < cells.length; x++) {
        const cell = cells[x];
        if (!cell || cell.origin !== y || !cell.text.trim()) continue;
        check(days[x] && cell.width === 1, badHtml);
        const label = cells.slice(0, first).reverse().map((part) => part.text.trim())
          .map((s) => /^第?\s*(\d{1,2})(?:\s*[-~－]\s*(\d{1,2}))?\s*节?$/.exec(s)).find(Boolean);
        check(label, badHtml);
        const start = numeric(label[1], 32);
        const end = integer(Math.max(+(label[2] || label[1]), start + cell.height - 1), 32);
        check(!label[2] || +label[2] >= start, badHtml);
        const lines = cell.text.trim().split('\n').map((s) => s.trim());
        check(lines.length >= 2 && lines.length <= 4, badHtml);
        const room = lines.length >= 3 ? lines.at(-2) : '';
        rows.push(row(lines[0], days[x], start, end, lines.length === 4 ? lines[1] : '', room, lines.at(-1)!));
        check(rows.length <= 500, badHtml);
      }
    }
  }
  check(rows.length, badHtml);
  return rows;
}

export function parseCourseFile(filename: string, text: string): CourseDraft {
  check(text.length <= 2 * 1024 * 1024 && new TextEncoder().encode(text).length <= 2 * 1024 * 1024, '课表文件不能超过 2 MiB。');
  check(!text.includes('\0') && !text.includes('\ufffd') && !text.startsWith('PK\u0003\u0004'), '请选择 UTF-8 文本格式的课表。');
  const source = text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  const suffix = filename.toLowerCase();
  let draft: CourseDraft;
  if (suffix.endsWith('.wakeup_schedule')) draft = wakeUp(source);
  else {
    check(/\.(?:csv|html?)$/.test(suffix), '请选择 CSV、HTML 或 WakeUp 课表文件。');
    const rows = suffix.endsWith('.csv') ? parseCsv(source) : parseHtml(source);
    draft = { startDate: '', maxWeek: 0, rows, times: [] };
  }
  check(draft.rows.length, '没有可导入的课程，请检查源文件。');
  const known = new Set(draft.times.map((t) => t.node));
  for (const item of draft.rows) {
    for (const range of parseWeeks(item.weeks)) draft.maxWeek = Math.max(range.endWeek, draft.maxWeek);
    if (!item.startTime) {
      for (let node = item.startNode; node <= item.endNode; node++) {
        if (!known.has(node)) draft.times.push({ node, startTime: '', endTime: '' });
        known.add(node);
      }
    }
  }
  draft.times.sort((a, b) => a.node - b.node);
  return draft;
}

const messages: Record<string, string> = {
  course_date: '请填写第一周的周一和学期总周数。',
  course_time: badTime,
  course_weeks: badWeek,
  course_duplicate: '同一天同名课程的首节相同，但时间或地点不同。请核对后再导入。',
  course_limit: '课程过多，请缩小导入范围。',
  stale_revision: '日程已更改或预览已过期。请重新预览。',
  invalid_input: badRow,
};
async function command<T>(name: string, args: Record<string, unknown>): Promise<T> {
  try { return await invoke<T>(name, args); }
  catch (e) {
    const known = typeof e === 'string' && Object.hasOwn(messages, e);
    throw new Error(known ? messages[e] : '课表操作失败，请检查本地存储后重试。');
  }
}

export function previewCourseImport(draft: CourseDraft): Promise<CoursePreview> {
  const rows = draft.rows.map(({ weeks, ...rest }) => ({ ...rest, weeks: parseWeeks(weeks) }));
  return command('course_preview', { input: { ...draft, rows } });
}

export function confirmCourseImport(token: string): Promise<void> {
  return command('course_confirm', { token });
}
