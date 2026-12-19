import { DateField } from './DayPicker';
import { validDayInput } from './dates';
import { TimeField } from './TimeField';
import { Choice } from './Choice';
import { saveTeachingTerm } from './teachingWeek';
import { useState, type ChangeEvent, type ClipboardEvent } from 'react';
import { confirmCourseImport, parseBrowserTable, parseCourseFile, previewCourseImport, type CourseDraft, type CoursePreview, type CourseRow, type CourseTime } from './courseImport';
import { ClipboardPaste, FileUp } from 'lucide-react';
import './course-import.css';

const pageSize = 5;

function withPeriods(draft: CourseDraft) {
  const times = new Map(draft.times.map((t) => [t.node, t]));
  for (const row of draft.rows) {
    if (row.startTime && row.endTime) continue;
    for (let node = Math.max(1, row.startNode); node <= Math.min(32, row.endNode); ++node) {
      if (!times.has(node)) times.set(node, { node, startTime: '', endTime: '' });
    }
  }
  return { ...draft, times: [...times.values()].sort((a, b) => a.node - b.node) };
}

export function CourseImportSettings() {
  const [draft, setDraft] = useState<CourseDraft>();
  const [preview, setPreview] = useState<CoursePreview>();
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  function edit(value?: CourseDraft) {
    setDraft(value);
    setPreview(undefined);
    setNotice('');
    setError('');
  }

  async function read(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file || busy) return;
    edit();
    setPage(0);
    if (file.size > 2 * 1024 * 1024) {
      setError('课表文件不能超过 2 MiB。');
      return;
    }
    setBusy(true);
    try {
      const text = await file.text().catch(() => { throw new Error('课表文件无法读取。'); });
      edit(parseCourseFile(file.name, text));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '课表文件无法读取。');
    } finally { setBusy(false); }
  }

  function paste(event: ClipboardEvent<HTMLTextAreaElement>) {
    event.preventDefault();
    if (busy || draft) return;
    setPage(0);
    try {
      const html = event.clipboardData.getData('text/html');
      edit(parseBrowserTable(html, html ? '' : event.clipboardData.getData('text/plain')));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '请复制完整的学期课表。');
    }
  }

  function changeRow(index: number, patch: Partial<CourseRow>) {
    if (!draft) return;
    const rows = draft.rows.map((r, i) => i === index ? { ...r, ...patch } : r);
    edit(withPeriods({ ...draft, rows }));
  }

  function changeTime(index: number, patch: Partial<CourseTime>) {
    if (!draft) return;
    edit({ ...draft, times: draft.times.map((t, i) => i === index ? { ...t, ...patch } : t) });
  }

  async function processDraft() {
    if (!draft || busy) return;
    setBusy(true);
    setError('');
    try {
      if (!preview) {
        if (!validDayInput(draft.startDate) || new Date(draft.startDate).getUTCDay() !== 1) {
          setError('请先选择第一教学周的周一。');
          return;
        }
        setPreview(await previewCourseImport(draft));
      } else {
        await confirmCourseImport(preview.token);
        const savedTerm = saveTeachingTerm(preview.startDate, preview.endDate);
        edit();
        setNotice(savedTerm ? '课表已导入日程。本地调课和停课记录已保留。' : '课表已导入，未能保存教学周显示设置。');
      }
    } catch (reason) {
      setPreview(undefined);
      setError(reason instanceof Error ? reason.message : '课表导入未完成。');
    } finally { setBusy(false); }
  }

  const start = page * pageSize;
  return <section className="course-import" aria-labelledby="course-import-title">
    <h2 id="course-import-title">导入课表</h2>
    {draft && <ol className="course-progress" aria-label="导入进度">
      <li>读取课表</li><li aria-current={!preview ? 'step' : undefined}>核对课程</li>
      <li aria-current={preview ? 'step' : undefined}>确认导入</li>
    </ol>}
    {!draft && <p>从常用浏览器复制正方课表，或选择 CSV、静态 HTML、WakeUp 备份。</p>}
    <details><summary>查看文件格式</summary>
      <p>CSV 首行按顺序填写「课程名称,星期,开始节数,结束节数,老师,地点,周数」。星期用 1 至 7 表示。周数可填 1-5、7-11单、12-16双。</p>
      <p>HTML 需要星期表头和节次行。WakeUp 文件扩展名为 .wakeup_schedule，第一周从文件所给日期所在周的周一算起。</p>
    </details>
    <fieldset disabled={busy}>
      {!draft && <div className="course-sources">
        <label className="course-file button subtle">
          <FileUp size={17} aria-hidden="true" />选择课表文件
          <input type="file" accept=".csv,.html,.htm,.wakeup_schedule" onChange={(event) => void read(event)} />
        </label>
        <details className="course-browser">
          <summary><ClipboardPaste size={17} aria-hidden="true" />从正方教务导入</summary>
          <p>在常用浏览器登录教务系统，打开整学期课表。选中包括星期和节次的整张表，按 Ctrl + C，再点下方粘贴。</p>
          <textarea aria-label="粘贴正方课表" placeholder="点这里，按 Ctrl + V" rows={1}
            autoComplete="off" spellCheck={false} value="" onChange={(event) => { event.currentTarget.value = ''; }} onPaste={paste} />
          <p>仅在本机解析本次粘贴的表格。无需提供账号、密码或口令。</p>
        </details>
      </div>}
      {draft && <>
        <p>请核对课程是否齐全。确认后会同步整个学期，旧课表中未包含的时段可能被移除。</p>
        <div className="term-fields">
          <label>第一教学周开始日期（周一）<DateField label="第一教学周开始日期" value={draft.startDate} required monday onChange={(startDate) => edit({ ...draft, startDate })} /></label>
          <label>学期周数<input type="number" min={1} max={53} value={draft.maxWeek || ''} onChange={(e) => edit({ ...draft, maxWeek: Number(e.target.value) })} /></label>
        </div>
        <p>共 {draft.rows.length} 条课程。按北京时间填写每节课的起止时间，单独设置的课程时间优先。</p>
        {draft.times.map(({ node, startTime, endTime }, index) => <div className="period-row" key={node}>
          <span>第 {node} 节</span>
          <TimeField aria-label={'第' + node + '节开始'} value={startTime} onChange={(value) => changeTime(index, { startTime: value })} />
          <TimeField aria-label={'第' + node + '节结束'} value={endTime} onChange={(value) => changeTime(index, { endTime: value })} />
        </div>)}
        {draft.rows.slice(start, start + pageSize).map((row, offset) => {
          const index = start + offset;
          const change = (patch: Partial<CourseRow>) => changeRow(index, patch);
          return <details key={index}>
            <summary>{row.title || '未命名课程'} · 周{'一二三四五六日'[row.day - 1]} · 第 {row.startNode}–{row.endNode} 节 · {row.weeks} 周 {row.room} {row.teacher} {row.startTime && row.startTime + '–' + row.endTime}</summary>
            <div className="term-fields">
              <label>课程名称<input value={row.title} onChange={(e) => change({ title: e.target.value })} /></label>
              <label>星期<Choice value={row.day} onChange={(e) => change({ day: Number(e.target.value) })}>
                {[...'一二三四五六日'].map((day, i) => <option key={day} value={i + 1}>周{day}</option>)}
              </Choice></label>
              <label>开始节数<input type="number" min={1} max={32} value={row.startNode || ''} onChange={(e) => change({ startNode: Number(e.target.value) })} /></label>
              <label>结束节数<input type="number" min={1} max={32} value={row.endNode || ''} onChange={(e) => change({ endNode: Number(e.target.value) })} /></label>
              <label>周数<input value={row.weeks} onChange={(e) => change({ weeks: e.target.value })} /></label>
              <label>老师<input value={row.teacher} onChange={(e) => change({ teacher: e.target.value })} /></label>
              <label>地点<input value={row.room} onChange={(e) => change({ room: e.target.value })} /></label>
              <label>单课开始<TimeField value={row.startTime} onChange={(value) => change({ startTime: value })} /></label>
              <label>单课结束<TimeField value={row.endTime} onChange={(value) => change({ endTime: value })} /></label>
            </div>
          </details>;
        })}
        {draft.rows.length > pageSize && <div className="settings-actions">
          <button type="button" className="button subtle" disabled={!page} onClick={() => setPage(page - 1)}>上一页</button>
          <span>{page + 1} / {Math.ceil(draft.rows.length / pageSize)}</span>
          <button type="button" className="button subtle" disabled={start + pageSize >= draft.rows.length} onClick={() => setPage(page + 1)}>下一页</button>
        </div>}
        {preview && <div className="course-import-preview" role="status">
          <p>{preview.startDate} 至 {preview.endDate} 已有 {preview.existing} 个来源时段。本次将写入 {preview.count} 个课程时段。</p>
          {preview.changes && (preview.changes.length ? <ul className="change-list">{preview.changes.map((line,i) => <li key={i}>{line}</li>)}</ul> : <p>与上次课表相同。</p>)}
          {preview.removed > 0 && <strong>旧课表中有 {preview.removed} 个时段将移除。本地调整过的课程会保留，需核对。</strong>}
        </div>}
        <div className="settings-actions">
          <button type="button" className="button subtle" onClick={() => edit()}>取消导入</button>
          <button type="button" className="button primary" onClick={() => void processDraft()} disabled={!draft.startDate || !draft.maxWeek}>
            {preview ? '确认导入' : '预览导入'}
          </button>
        </div>
      </>}
    </fieldset>
    {error && <p className="error-text" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
