import { PagedSelect } from './Pagination';
import { useEffect, useState } from 'react';
import type { Course, VersionSummary } from '../shared/types';
import { api } from './api';
export function History({
  course,
  disabled,
  restored,
  error,
}: {
  course: Course;
  disabled: boolean;
  restored: (c: Course) => void;
  error: (message: string) => void;
}) {
  const [versions, setVersions] = useState<VersionSummary[]>([]);
  const [selected, setSelected] = useState('');
  useEffect(() => {
    let current = true;
    setSelected('');
    void api
      .history(course.id)
      .then(rows => { if (current) setVersions(rows); })
      .catch((e) => { if (current) error(String(e)); });
    return () => { current = false; };
  }, [course.id, course.revision]);
  return (
    <section className="history-control">
      <h3>恢复工程设置</h3>
      <p className="subtle-note">
        回退讲稿、页面顺序与设置，保留所有已生成素材。当前设置也会保存为历史版本。
      </p>
      <PagedSelect name="工程历史" aria-label="工程历史版本" value={selected} onChange={(e) => setSelected(e.target.value)}>
        <option value="">选择历史版本</option>
        {versions.map((v) => (
          <option key={v.revision} value={v.revision}>
            版本 {v.revision} · {new Date(v.updatedAt).toLocaleString()} · {v.slideCount} 页
          </option>
        ))}
      </PagedSelect>
      <button
        className="button"
        disabled={disabled || !selected}
        title={disabled ? '请先保存当前更改并等待操作完成' : undefined}
        onClick={() => {
          void api
            .restoreVersion(course.id, Number(selected))
            .then(restored)
            .catch((e) => error(e.message));
        }}
      >
        恢复选中版本
      </button>
    </section>
  );
}
