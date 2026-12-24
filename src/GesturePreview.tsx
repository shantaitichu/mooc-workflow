import { useRef, useState } from 'react';
import type { Course, MotionAsset } from '../shared/types';
import { api } from './api';

export function GesturePreview({ course, motion }: { course: Course; motion: MotionAsset }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [url, setUrl] = useState('');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const idleId = course.speaker.idleAssetId;
  const info = course.assets.find(a => a.id === motion.assetId)?.info;
  async function open() {
    if (!idleId || loading) return;
    dialog.current?.showModal();
    setMessage('正在合成待机和动作，首次预览需要一些时间…');
    setLoading(true);
    try {
      const src = await api.gesturePreview(course.id, motion.id, idleId);
      if (dialog.current?.open) setUrl(src);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '衔接预览失败，请重试。');
    } finally {
      setLoading(false);
    }
  }
  return (
    <>
      <button type="button" className="button" onClick={() => void open()} disabled={loading || !idleId}>
        {loading ? '准备预览中…' : '预览待机衔接'}
      </button>
      <dialog className="gesture-preview" ref={dialog} onClose={() => setUrl('')} aria-label="待机衔接预览">
        <header>
          <strong>{motion.name}</strong>
          <button className="button" onClick={() => dialog.current?.close()}>关闭</button>
        </header>
        <p>待机 1 秒 → 动作 4 秒 → 待机 1 秒
          {info?.width && info.height ? ' · ' + info.width + ' × ' + info.height : ''}
        </p>
        {url ? <video src={url} autoPlay muted controls playsInline /> : <p role="status">{message}</p>}
      </dialog>
    </>
  );
}
