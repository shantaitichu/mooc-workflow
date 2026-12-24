import { existsSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// A hook may run between two segments of a single page, when the model queue is empty.
// Check the desktop task as well as the local worker before publishing a new release.
export function workstationBusy(root: string, config: NodeJS.ProcessEnv) {
  const tables = [
    [
      path.resolve(root, config.MOOC_DATA_DIR || '.data/desktop', 'workspace/workspace.sqlite'),
      "SELECT 1 FROM tasks WHERE json_extract(data,'$.status')='running' LIMIT 1",
    ],
    [
      path.resolve(root, config.CLOUD_DATA_DIR || '.data/cloud', 'cloud.sqlite'),
      "SELECT 1 FROM jobs WHERE status IN ('queued','running') LIMIT 1",
    ],
  ];
  for (const [file, sql] of tables) {
    if (!existsSync(file)) continue;
    try {
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        if (db.prepare(sql).get()) return true;
      } finally {
        db.close();
      }
    } catch {
      // A locked or migrating database is not evidence that the machine is idle.
      return true;
    }
  }
  return false;
}
