import { PagedRows, PagedSelect } from './Pagination';
import { useEffect, useState } from 'react';
import type { Course, LocalModelLibrary, LocalModelStatus } from '../shared/types';
import { api } from './api';

type Family = LocalModelLibrary['families'][number]['model'];

export function useModelLibrary(endpoint?: string, accountId?: string) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ endpoint: string; library?: LocalModelLibrary; error?: string; loading: boolean }>();
  useEffect(() => {
    if (!endpoint) return;
    let active = true;
    setResult(previous => ({ endpoint, library: previous?.endpoint === endpoint ? previous.library : undefined, loading: true }));
    api.localModelLibrary().then(library => {
      if (active) setResult({ endpoint, library, loading: false });
    }).catch((error: Error) => {
      if (active) setResult({ endpoint, error: error.message, loading: false });
    });
    return () => { active = false; };
  }, [endpoint, revision, accountId]);
  return { ...(result?.endpoint === endpoint ? result : undefined), refresh: () => setRevision(r => r + 1) };
}

export function weightName(library: LocalModelLibrary | undefined, family: Family, id?: string) {
  if (!id) return '';
  return library?.families.find(f => f.model === family)?.weights.find(w => w.id === id)?.name ?? id.slice(0, 12);
}

export function LocalModelSettings({ catalog, models, course, select }: {
  catalog: ReturnType<typeof useModelLibrary>;
  models: LocalModelStatus[];
  course?: Course;
  select(family: Family, id: string): void;
}) {
  const { library, error, loading, refresh } = catalog;
  return <section className="card">
    <div className="section-row"><h2>服务器本地模型</h2>
      <button type="button" onClick={refresh} disabled={loading}>{loading ? '正在读取目录…' : '刷新模型目录'}</button>
    </div>
    <div className="cost-details"><span>预算</span><b>不适用</b></div>
    {library && <p>服务器模型目录 <code>{library.directory}</code>。将兼容的 .pth 文件放入对应子目录，复制完成后刷新。</p>}
    {error && <p role="alert">{error}</p>}
    <table><thead><tr><th>模型</th><th>状态</th><th>当前课程使用的权重</th></tr></thead>
      <PagedRows label="服务器模型" rows={models}>{m => {
        const family = library?.families.find(f => f.model === m.id);
        const id = family && course?.localWeights?.[family.model];
        return <tr key={m.id}><td>{m.name}{family && <p><code>{family.folder}/</code> · {family.format}</p>}</td>
          <td>{m.available ? '可用' : '不可用'}</td>
          <td>{m.id==='minimax-h3-local' ? 'FL2VA · NF4（首尾帧）' : family && course ? <PagedSelect name="模型权重" aria-label={m.name + '权重'} value={id ?? ''}
            onChange={event => select(family.model, event.target.value)}>
            <option value="">随引擎安装的默认权重</option>
            {id && !family.weights.some(w => w.id === id) && <option value={id} disabled>原权重缺失 · {id.slice(0, 12)}</option>}
            {family.weights.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
          </PagedSelect> : !course ? '请先打开课程' : '目录尚未就绪'}</td>
        </tr>;
      }}</PagedRows></table>
  </section>;
}
