import type { CloudJob, LocalTask } from './types';

export const pageSize = 10;

// A task interrupted by an app exit is only timed up to its last saved progress.
export function recordTask(task: LocalTask, now = Date.now()): LocalTask {
  if (task.finishedAt) return task;
  const startedAt = task.startedAt ?? task.createdAt;
  return {
    ...task,
    startedAt,
    durationMs: Math.max(task.durationMs ?? 0, now - Date.parse(startedAt)),
    finishedAt: task.status === 'running' ? undefined : new Date(now).toISOString(),
  };
}

export function taskTime(task: LocalTask | CloudJob, now: number) {
  const live = task.status === 'running';
  if (task.status === 'queued') return '等待执行';
  if (task.status === 'unknown') return '运行时长待核查';
  const ms = live
    ? Math.max(task.durationMs ?? 0, now - Date.parse(task.startedAt ?? task.createdAt))
    : task.durationMs;
  if (ms == null || !Number.isFinite(ms)) return '运行时长未记录';
  const label =
    'kind' in task && !task.startedAt && task.status !== 'cancelled'
      ? '含排队耗时'
      : !live && !task.finishedAt
        ? '已记录时长'
        : '运行时长';
  return label + ' ' + formatDuration(ms, live);
}

export function formatDuration(ms: number, live = false) {
  const seconds = Math.floor(ms / 1000);
  const elapsed = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
  return !live && ms > 0 && ms < 1000 ? '不足 1 秒' : elapsed;
}
