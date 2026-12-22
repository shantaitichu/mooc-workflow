import {
  Children,
  isValidElement,
  useEffect,
  useState,
  type ReactNode,
  type SelectHTMLAttributes,
} from 'react';
import { ChevronLeft, ChevronRight, Clock3 } from 'lucide-react';
import { pageSize, taskTime } from '../shared/task-time';
import type { CloudJob, LocalTask, PageResult } from '../shared/types';
import './pagination.css';

export function usePages(count: number, size = pageSize, scope = '', follow = -1) {
  const pages = Math.max(1, Math.ceil(count / size));
  const initial = Math.max(0, Math.floor(follow / size));
  const [stored, setStored] = useState({ scope, follow, page: initial });
  const page = Math.min(
    pages - 1,
    stored.scope !== scope || stored.follow !== follow ? initial : stored.page,
  );
  if (page !== stored.page || scope !== stored.scope || stored.follow !== follow)
    setStored({ scope, follow, page });
  const offset = page * size;
  return {
    count,
    size,
    pages,
    page,
    offset,
    go: (to: number) => setStored({ scope, follow, page: Math.max(0, Math.min(pages - 1, Math.floor(to))) }),
    slice: <T,>(rows: T[]) => rows.slice(offset, offset + size),
  };
}

type Paging = ReturnType<typeof usePages>;
export function Pager({ state, label, mini = false }: { state: Paging; label: string; mini?: boolean }) {
  const { page, pages, go, count, offset, size } = state;
  if (pages < 2) return null;
  const first = offset + 1,
    last = Math.min(count, offset + size);
  return (
    <div role="group" aria-label={label + '分页'} className={'pager' + (mini ? ' mini' : '')}>
      {!mini && (
        <span className="page-range">
          {first}–{last} / {count} 条
        </span>
      )}
      <button
        type="button"
        disabled={!page}
        aria-label={label + '上一页'}
        title="上一页"
        onClick={() => go(page - 1)}
      >
        <ChevronLeft size={14} />
      </button>
      <span className="pager-number" title={'第 ' + first + '–' + last + ' 条，共 ' + count + ' 条'}>
        <input
          key={page}
          aria-label={label + '页码'}
          type="text"
          inputMode="numeric"
          style={{ width: Math.max(2, String(pages).length) + 1 + 'ch' }}
          defaultValue={page + 1}
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            if (e.key === 'Escape') e.currentTarget.value = String(page + 1);
            if (e.key === 'Enter' || e.key === 'Escape') {
              e.preventDefault();
              e.currentTarget.blur();
            }
          }}
          onBlur={(e) => {
            const value = e.currentTarget.value.trim();
            e.currentTarget.value = String(page + 1);
            if (/^\d+$/.test(value)) go(Number(value) - 1);
          }}
        />
        <span aria-live="polite">/ {pages}</span>
      </span>
      <button
        type="button"
        disabled={page + 1 >= pages}
        aria-label={label + '下一页'}
        title="下一页"
        onClick={() => go(page + 1)}
      >
        <ChevronRight size={14} />
      </button>
    </div>
  );
}

export function Paged<T>({
  rows,
  label,
  size,
  children,
}: {
  rows: T[];
  label: string;
  size?: number;
  children: (row: T, index: number) => ReactNode;
}) {
  const state = usePages(rows.length, size);
  return (
    <>
      {state.slice(rows).map((row, i) => children(row, state.offset + i))}
      <Pager state={state} label={label} />
    </>
  );
}

// Keep the selected value and the default option available when browsing another page.
export function PagedSelect({
  name,
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { name: string }) {
  const options = Children.toArray(children).filter((node) =>
    isValidElement<{ value: string | number }>(node),
  );
  const rows = options.filter((o) => o.props.value !== '');
  const selected = rows.findIndex((o) => String(o.props.value) === String(props.value));
  const state = usePages(rows.length, 12, name, selected);
  if (state.pages === 1) return <select {...props}>{children}</select>;
  const current = state.slice(rows);
  return (
    <span className="paged-select">
      <select {...props}>
        {options.filter((o) => o.props.value === '')}
        {selected >= 0 && !current.includes(rows[selected]) && rows[selected]}
        {current}
      </select>
      <Pager state={state} label={name} mini />
    </span>
  );
}

export function Duration({ task }: { task: LocalTask | CloudJob }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (task.status !== 'running') return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [task.status, task.id]);
  return (
    <span className="task-time">
      <Clock3 size={13} />
      {taskTime(task, now)}
    </span>
  );
}

export function usePageRequest<T>(
  load: (page: number) => Promise<PageResult<T>>,
  refreshKey?: unknown,
  poll = 0,
) {
  const [result, setResult] = useState<PageResult<T> & { page: number }>({ total: 0, items: [], page: -1 });
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const state = usePages(result.total);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const page = state.page;
    const run = async () => {
      try {
        const next = await load(page);
        if (active) {
          setResult({ ...next, page });
          setError('');
        }
      } catch (e) {
        if (active) setError(e instanceof Error ? e.message : String(e));
      }
      if (active && poll) timer = setTimeout(run, poll);
    };
    void run();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [load, state.page, poll, revision, refreshKey]);
  return {
    state,
    rows: result.page === state.page ? result.items : [],
    error,
    loading: result.page !== state.page && !error,
    refresh: () => setRevision((n) => n + 1),
  };
}

export function PagedRows<T>({
  rows,
  label,
  children,
}: {
  rows: T[];
  label: string;
  children: (row: T) => ReactNode;
}) {
  const state = usePages(rows.length);
  return (
    <>
      <tbody>{state.slice(rows).map((row) => children(row))}</tbody>
      {state.pages > 1 && (
        <tfoot>
          <tr>
            <td colSpan={10}>
              <Pager state={state} label={label} />
            </td>
          </tr>
        </tfoot>
      )}
    </>
  );
}

export function RemotePage<T>({
  load,
  refreshKey,
  label,
  children,
}: {
  load: (page: number) => Promise<PageResult<T>>;
  refreshKey?: unknown;
  label: string;
  children: (rows: T[]) => ReactNode;
}) {
  const { state, rows, error, loading, refresh } = usePageRequest(load, refreshKey);
  return (
    <>
      {error ? (
        <p role="alert">
          {error} <button onClick={refresh}>重新加载</button>
        </p>
      ) : loading ? (
        <p role="status">读取中…</p>
      ) : (
        children(rows)
      )}
      <Pager label={label} state={state} />
    </>
  );
}
