import { ExchangeSettings } from './ExchangeSettings';
import { syncPrefs } from './portable';
import { invoke } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';
import './backups.css';

interface Snapshot { id: string; createdMs: number; sizeBytes: number }
interface Report { portable: boolean; profile?: string; items: Snapshot[]; pending?: string; rollback?: string; outcome?: string; dailyError?: string }

function detail(code: unknown) {
  switch (code) {
    case 'snapshot_invalid': return '内容不完整或校验失败，请使用其他备份。';
    case 'snapshot_path': return '备份路径异常，请检查目录和链接。';
    case 'snapshot_version': return '备份版本与当前程序不兼容。';
    case 'snapshot_limit': return '文件数量或大小超出上限。';
    case 'snapshot_space': return '可用空间不足，请释放磁盘空间。';
    case 'restore_pending': return '已安排恢复，请先取消或重启。';
    default: return '请检查目录权限和可用空间，再重试。';
  }
}

function timestamp(item: Snapshot) {
  return new Date(item.createdMs).toLocaleString('zh-CN', { hour12: false });
}

export function BackupSettings() {
  const [report, setReport] = useState<Report>();
  const [selected, select] = useState<Snapshot>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const pending = useRef(false);

  async function run(command: 'backup_status' | 'backup_create' | 'backup_restore', id?: string | null) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (command === 'backup_create' || (command === 'backup_restore' && id)) await syncPrefs();
      const response = await invoke<Report>(command, id === undefined ? undefined : { id });
      if (!Array.isArray(response?.items)) throw new Error();
      setReport(response);
      select(undefined);
      if (command === 'backup_create') setNotice('已创建并校验备份。');
      if (id === null) setNotice('已取消恢复。');
    } catch (reason) {
      setError('操作未完成。' + detail(reason));
    } finally {
      setBusy(false);
      pending.current = false;
    }
  }

  useEffect(() => { void run('backup_status'); }, []);
  const scheduled = report?.items.find((item) => item.id === report.pending);

  return <section className="backup-settings" aria-labelledby="backup-title">
    {report && !report.pending && !selected && <ExchangeSettings refresh={() => void run('backup_status')}/>}
    <h2 id="backup-title">本地备份</h2>
    <p>有记录时，运行期间每 24 小时自动备份一次，手动和自动合计保留最近 7 份。图片、回收站和遮挡内容均以明文保存。</p>
    {report && <p>位置为{report.portable ? '便携版目录下的 data\\backups' : report.profile ? '%LOCALAPPDATA%\\' + report.profile + '\\data\\backups' : '本机应用数据目录下的 backups'}。仅恢复自己保管的备份。</p>}
    {report?.portable && <details>
      <summary>更新便携版时怎样保留数据？</summary>
      <p>先点“立即备份”，确认成功后从托盘彻底退出。复制整个旧版文件夹，在副本中用新版文件替换程序，保留 portable.flag、data 和 webview。打开副本核对日程、附件和教学周，确认前保留旧版。</p>
      <p>新版备份包含数据库、图片、教学周、课间排序和首页等偏好。设备上的热键、显示器和授权设置单独管理。</p>
    </details>}
    {report?.outcome === 'restored' && <p role="status">上次启动已恢复数据。智能理解已切回仅本地。</p>}
    {report?.outcome && report.outcome !== 'restored' && <p role="alert">恢复未完成，仍使用原库。{detail(report.outcome)}</p>}
    {report?.dailyError && <p role="alert">备份失败。{detail(report.dailyError)}</p>}
    {report?.pending ? <div>
      {scheduled ? <p role="status">已安排恢复 {timestamp(scheduled)}。请保存草稿，从托盘彻底退出，再打开 Mimo。恢复前暂停自动备份。</p>
        : <p role="alert">找不到已选的备份，或它没有通过校验。请取消恢复，重新选择一份可用备份。取消前自动备份已暂停。</p>}
      <button type="button" className="button subtle" disabled={busy} onClick={() => void run('backup_restore', null)}>取消恢复</button>
    </div> : selected ? <div>
      <p>下次启动时{selected.id === report?.rollback ? '回到上次恢复前' : '恢复'} {timestamp(selected)} 的数据？先备份当前库，再切换到独立副本。之后的修改不会合并，云授权也不会恢复。</p>
      <div className="backup-actions">
        <button type="button" className="button subtle" disabled={busy} onClick={() => select(undefined)}>返回列表</button>
        <button type="button" className="button primary" disabled={busy} onClick={() => void run('backup_restore', selected.id)}>确认下次启动恢复</button>
      </div>
    </div> : <>
      <div className="backup-actions">
        <button type="button" className="button primary" disabled={busy || !report} onClick={() => void run('backup_create')}>立即备份</button>
        <button type="button" className="button subtle" disabled={busy} onClick={() => void run('backup_status')}>重新校验</button>
      </div>
      {report && !report.items.length && <p>暂无通过校验的备份。</p>}
      {report?.items.map((item) => <div key={item.id} className="backup-item">
        <span>{item.id === report.rollback && <strong>上次恢复前 · </strong>}{timestamp(item)} · {Math.ceil(item.sizeBytes / 1024).toLocaleString('zh-CN')} KB</span>
        <button type="button" className="button subtle" disabled={busy} aria-label={(item.id === report.rollback ? '回到上次恢复前 ' : '恢复 ') + timestamp(item)} onClick={() => { select(item); setError(''); setNotice(''); }}>{item.id === report.rollback ? '回退' : '恢复'}</button>
      </div>)}
    </>}
    {error && <p className="error-text" role="alert">{error}</p>}
    {(busy || notice) && <p role="status">{busy ? '正在校验备份…' : notice}</p>}
  </section>;
}
