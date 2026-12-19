import { useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { BatchPanel } from './BatchPanel';
import { label as formatRow, catalog, parseBundle, serializeBundle, type Bundle } from './exchange';
import demo from './judges.mimo.json?raw';
import { ScheduleDialog } from './ScheduleEditor';
import { syncPrefs } from './portable';
import { Choice } from './Choice';

type Copy = {id: string; createdMs: number; sizeBytes: number};
export function ExchangeSettings({ refresh }: { refresh: () => void }) {
  const [bundle, preview] = useState<Bundle>();
  const [path, edit] = useState('');
  const [copies, show] = useState<Copy[]>([]);
  const [chosen, select] = useState('');
  const [output, review] = useState('');
  const outputRows = output ? parseBundle(output) : undefined;
  const [include, toggle] = useState(false);
  const [notice, report] = useState('');
  const [error, fail] = useState('');
  const [busy, wait] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  async function run(task: () => Promise<void>) {
    if (busy) return;
    wait(true); report(''); fail('');
    try { await task(); }
    catch (e) { fail(e instanceof Error ? e.message : '未完成，请检查文件、备份目录或写入权限。'); }
    finally { wait(false); }
  }
  async function readFile(f: File) {
    if (f.size > 4_000_000) throw Error('文件超过 4 MB 上限。');
    preview(parseBundle(await f.text()));
  }
  async function exportFile() {
    const data = await catalog(include);
    review(serializeBundle(data, include));
  }
  async function migrate(id: string | null) {
    if (id) await syncPrefs();
    const items = await invoke<Copy[]>('migration',{path,id});
    show(id ? [] : items);
    select(items[0]?.id ?? '');
    if (id) refresh();
    else if (!items.length) report('这个目录中没有已校验的备份。');
  }
  return <section className="exchange-settings">
    <h2>日程导入与导出</h2>
    <p>可以先体验一周校园生活。示例从今天开始，包含课程、兼职和生活待办。</p>
    <div className="backup-actions">
      <button type="button" className="button primary" disabled={busy} onClick={() => void run(async () => preview(parseBundle(demo)))}>预览评委示例</button>
      <button type="button" className="button subtle" disabled={busy} onClick={() => file.current?.click()}>导入文件</button>
      <button type="button" className="button subtle" disabled={busy} onClick={() => void run(exportFile)}>导出日程</button>
      <input type="file" accept=".json" hidden ref={file} aria-label="选择日程文件" onChange={e => {
        const f = e.target.files?.[0]; e.target.value = ''; if (f) void run(() => readFile(f));
      }}/>
    </div>
    <label className="bundle-choice"><input type="checkbox" checked={include} onChange={e => toggle(e.target.checked)}/>附带未安排的待办和随手记正文</label>
    <p>明文文件包含固定安排和课程时间、地点。课程作为普通日程导入。图片、遮挡内容、专注和勋章留在本机。</p>
    {bundle && <BatchPanel bundle={bundle} close={() => preview(undefined)} />}
    {output && <ScheduleDialog title="核对导出内容" busy={busy} onClose={() => review('')}>
      <div className="batch-panel"><p>文件保存在本机 data／exports 文件夹。请先检查要分享的内容。</p>
        <div className="batch-rows">{outputRows?.events.map((e,i) => <div key={i}>{formatRow(e)}</div>)}
          {outputRows?.notes.map(([,s],i) => <div key={i}>{s}</div>)}</div>
        <div className="schedule-dialog-actions"><button type="button" className="button subtle" disabled={busy} onClick={() => review('')}>取消</button>
          <button type="button" className="button primary" disabled={busy} onClick={() => void run(async () => {
            const latest = serializeBundle(await catalog(include), include);
            if (latest !== output) { review(''); throw Error('内容有变化，请重新核对导出内容。'); }
            const location = await invoke<string>('write_exchange',{content:output}); report('已导出到 ' + location); review('');
          })}>确认导出</button></div>
        {error && <p role="alert">{error}</p>}
      </div></ScheduleDialog>}
    <details><summary>从旧版便携目录迁移</summary>
      <p>先在旧版立即备份并退出，然后粘贴旧版 Mimo 文件夹的完整路径。旧版未写入备份的偏好需保留原 webview 目录。</p>
      <input type="text" aria-label="旧版目录" placeholder="旧版 Mimo 文件夹路径" value={path} disabled={busy}
        onChange={e => {edit(e.target.value); show([]);}}/>
      <button type="button" className="button subtle" disabled={busy || !path.trim()} onClick={() => void run(() => migrate(null))}>查找备份</button>
      {!!copies.length && <>
        <Choice aria-label="迁移来源" value={chosen} onChange={e => select(e.target.value)}>
          {copies.map(c => <option key={c.id} value={c.id}>{new Date(c.createdMs).toLocaleString('zh-CN')} · {Math.ceil(c.sizeBytes/1024)} KB</option>)}
        </Choice>
        <p>下次启动切换到所选备份，先备份当前库。期间的编辑不会合并，原目录保留，云授权关闭。</p>
        <button className="button primary" type="button" disabled={busy || !chosen} onClick={() => void run(() => migrate(chosen))}>确认迁移并在重启后恢复</button>
      </>}
    </details>
    {notice && <p className="export-path" role="status">{notice}</p>}
    {error && !output && <p className="error-text" role="alert">{error}</p>}
  </section>;
}
