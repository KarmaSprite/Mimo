import { Mic, X } from 'lucide-react';

export function VoiceInput({ disabled, active, onToggle, helpId }: {
  disabled: boolean; active: boolean; onToggle: () => void; helpId: string;
}) {
  return <button type="button" className="button subtle voice-input" aria-label="Windows 听写（需联网）"
    title="Windows 听写（需联网）" aria-expanded={active} aria-controls={active ? helpId : undefined}
    disabled={disabled} onClick={onToggle}><Mic size={16} />联网听写</button>;
}

export function VoiceHelp({ id, onClose }: { id: string; onClose: () => void }) {
  return <div id={id} className="voice-help" role="status">
    <div><strong>Windows 听写需联网</strong>
      <p>按 <kbd>Win + H</kbd> 启动，在 Windows 面板停止。微软的在线服务会处理语音。此功能独立于 DeepSeek 授权。</p>
      <p>{!navigator.onLine && '当前可能已离线。'}如麦克风被拒绝、没有网络或听写不可用，可直接打字。核对文字后点击保存。</p>
    </div>
    <button type="button" className="icon-button" aria-label="收起听写说明" onClick={onClose}><X size={16} /></button>
  </div>;
}
