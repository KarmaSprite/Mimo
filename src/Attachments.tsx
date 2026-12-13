import { ImageIcon } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { readImage, type Attachment } from './memos';

function ImagePreview({ memoId, attachment, number }: { memoId: string; attachment: Attachment; number: number }) {
  const [open, setOpen] = useState(false);
  const [src, setSrc] = useState('');
  const [error, setError] = useState(false);
  const panel = useId();
  const { id, mime } = attachment;

  useEffect(() => {
    if (!open) return;
    let closed = false;
    void readImage(memoId, { id, mime }).then((value) => {
      if (!closed) setSrc(value);
    }, () => {
      if (!closed) setError(true);
    });
    return () => { closed = true; };
  }, [open, memoId, id, mime]);

  return (
    <div className={`attachment${open ? ' open' : ''}`}>
      <button
        type="button" className="button attachment-chip" aria-expanded={open} aria-controls={open ? panel : undefined}
        aria-label={`${open ? '收起' : '展开'}图片 ${number}`} onClick={() => {
          setSrc('');
          setError(false);
          setOpen(!open);
        }}
      ><ImageIcon size={15} />图片 {number}</button>
      {open && (
        <div className="attachment-preview" id={panel}>
          {error ? <p role="status">图片暂时无法读取。</p> : src ? (
            <img src={src} alt={`备忘附件 ${number}`} onError={() => setError(true)} />
          ) : <p role="status">正在读取图片…</p>}
        </div>
      )}
    </div>
  );
}

export function Attachments({ memoId, items }: { memoId: string; items: Attachment[] }) {
  if (!items.length) return null;
  return (
    <div className="attachments" aria-label="本地图片">
      {items.map((image, index) => <ImagePreview key={image.id} memoId={memoId} attachment={image} number={index + 1} />)}
    </div>
  );
}
