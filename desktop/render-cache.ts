import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileDigest } from '../shared/media-tools';
import type { restoreDriverAlpha } from './actor-video';

type Mask = Parameters<typeof restoreDriverAlpha>[2];
type Record = {
  key: string;
  jobId: string;
  digest: string;
  frame: { width: number; height: number };
  mask?: { source: 'driver' | 'still' | 'idle'; digest: string; codec?: string; sampleMs?: number };
};

// Only a verified model result belongs to the cache. A .part file never serves as a checkpoint.
export function lipCheckpoint(output: string, idle: string, key: string) {
  const record = output + '.checkpoint.json';
  const sources = {
    idle,
    driver: path.join(path.dirname(output), 'performer.webm'),
    still: path.join(path.dirname(output), 'portrait-driver.webm'),
  };
  return {
    save(jobId: string, frame: Record['frame'], mask?: Mask) {
      const entry: Record = { key, jobId, frame, digest: fileDigest(output) };
      if (mask) {
        const source =
          mask.file === sources.driver ? 'driver' : mask.file === sources.still ? 'still' : 'idle';
        entry.mask = { source, codec: mask.codec, sampleMs: mask.sampleMs, digest: fileDigest(mask.file) };
      }
      const tmp = record + '.' + randomUUID() + '.part';
      writeFileSync(tmp, JSON.stringify(entry));
      renameSync(tmp, record);
    },
    load() {
      try {
        const entry: Record = JSON.parse(readFileSync(record, 'utf8'));
        if (entry.key !== key || !entry.jobId || !entry.frame || fileDigest(output) !== entry.digest) return;
        let mask: Mask | undefined;
        if (entry.mask) {
          const { source, digest, codec, sampleMs } = entry.mask;
          const file = sources[source];
          if (!file || fileDigest(file) !== digest) return;
          mask = { file, loop: source !== 'driver', codec, sampleMs };
        }
        return { jobId: entry.jobId, frame: entry.frame, mask };
      } catch {
        return;
      }
    },
  };
}
