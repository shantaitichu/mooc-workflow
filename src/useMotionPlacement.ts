import { useEffect, useState } from 'react';
import type { MotionPlacement } from '../shared/presenter-frame';
import { api } from './api';

const requests = new Map<string, Promise<MotionPlacement | null>>();

export function useMotionPlacements(courseId: string, idleId: string | undefined, assetIds: string[]) {
  const [results, setResults] = useState<Record<string, MotionPlacement | null>>({});
  const prefix = courseId + '/' + idleId + '/';
  const ids = [...new Set(assetIds)].sort().join(',');
  useEffect(() => {
    if (!idleId || !ids) return;
    let active = true;
    for (const actionId of ids.split(',')) {
      const key = prefix + actionId;
      let request = requests.get(key);
      if (!request) {
        request = Promise.resolve()
          .then(() => api.motionPlacement?.(courseId, idleId, actionId) ?? null)
          .catch(() => {
            requests.delete(key); // A later visit can retry a transient media read failure.
            return null;
          });
        requests.set(key, request);
      }
      void request.then((placement) => {
        if (active) setResults((old) => (old[key] === placement ? old : { ...old, [key]: placement }));
      });
    }
    return () => {
      active = false;
    };
  }, [courseId, idleId, ids, prefix]);
  return (actionId: string): MotionPlacement | null | undefined => results[prefix + actionId];
}
