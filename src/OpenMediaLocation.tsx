import { useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { api } from './api';

export function OpenMediaLocation({
  courseId,
  id,
  label = '打开保存位置',
}: {
  courseId: string;
  id: string;
  label?: string;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  async function open() {
    setPending(true);
    setError('');
    try {
      await api.openMediaLocation(courseId, id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      <button
        type="button"
        className="text-button media-location"
        disabled={pending}
        onClick={open}
        title={label}
      >
        <FolderOpen size={14} /> {label}
      </button>
      {error && (
        <span className="media-location-error" role="alert">
          {error}
        </span>
      )}
    </>
  );
}
