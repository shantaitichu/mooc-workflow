import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Asset } from '../shared/types';
import { fitPresenter, type MotionPlacement } from '../shared/presenter-frame';
import { actorInput, sourceFrame } from './actor-video';
import { probe } from './media';
import type { WorkspaceStore } from './store';

const execFileAsync = promisify(execFile);
type Frame = { width: number; height: number };
type Anchor = { x: number; top: number; height: number; headWidth?: number };
type Measurement = { frame: Frame; anchor?: Anchor };
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

// Work from the largest opaque component so that stray matte pixels cannot define the lecturer's size.
// The width of the head above the neck is a stable reference even when an arm extends sideways.
function findAnchor(alpha: Buffer, width: number, height: number, frame: Frame): Anchor | undefined {
  if (alpha.length !== width * height) return;
  const mask = Uint8Array.from(alpha, (value) => Number(value >= 128));
  const queue = new Int32Array(mask.length);
  let largest = new Int32Array(0);
  for (let seed = 0; seed < mask.length; seed++) {
    if (!mask[seed]) continue;
    let first = 0,
      end = 1;
    queue[0] = seed;
    mask[seed] = 0;
    while (first < end) {
      const i = queue[first++],
        x = i % width;
      for (const next of [x ? i - 1 : -1, x + 1 < width ? i + 1 : -1, i - width, i + width]) {
        if (next < 0 || next >= mask.length || !mask[next]) continue;
        mask[next] = 0;
        queue[end++] = next;
      }
    }
    if (end > largest.length) largest = queue.slice(0, end);
  }
  if (largest.length < mask.length * 0.005 || largest.length > mask.length * 0.98) return;
  const left = new Int32Array(height).fill(width),
    right = new Int32Array(height).fill(-1);
  for (const i of largest) {
    const x = i % width,
      y = Math.floor(i / width);
    left[y] = Math.min(left[y], x);
    right[y] = Math.max(right[y], x);
  }
  const rows = Array.from(right, (v, y) => Math.max(0, v - left[y] + 1));
  const top = rows.findIndex((v) => v >= 3);
  let bottom = height - 1;
  while (bottom > top && rows[bottom] < 3) bottom--;
  const span = bottom - top + 1;
  if (top < 0 || span < 24) return;
  const sx = frame.width / width,
    sy = frame.height / height;
  const result: Anchor = { x: 0, top: top * sy, height: span * sy };
  let peak = 0,
    peakRow = top,
    neck = false;
  for (let y = top + 2; y < top + 0.48 * span && y + 2 < height; y++) {
    const size = median(rows.slice(y - 2, y + 3));
    if (size > peak) {
      peak = size;
      peakRow = y;
    }
    if (
      size < peak * 0.83 &&
      peak >= 8 &&
      (y - top) * sy > peak * sx * 0.65 &&
      (y - top) * sy < peak * sx * 1.9
    ) {
      neck = true;
      break;
    }
  }
  const centerRow = neck ? peakRow : top + Math.round(span * 0.1);
  const centers: number[] = [];
  for (let y = Math.max(top, centerRow - 3); y <= Math.min(bottom, centerRow + 3); y++) {
    if (rows[y] >= 3) centers.push((right[y] + left[y] + 1) * 0.5 * sx);
  }
  if (!centers.length) return;
  result.x = median(centers);
  if (neck) result.headWidth = peak * sx;
  return result;
}

// Both the renderer IPC and the offline encoder use the same immutable per-file measurements.
// Limit concurrent decoders during timeline preloading.
const measured = new Map<string, Promise<Measurement>>();
let active = 0;
const waiting: Array<() => void> = [];
async function measure(
  store: WorkspaceStore,
  courseId: string,
  asset: Asset,
  ffmpeg: string,
): Promise<Measurement> {
  const key = asset.sha256 || courseId + '/' + asset.id;
  const existing = measured.get(key);
  if (existing) return existing;
  const read = async (): Promise<Measurement> => {
    if (active >= 2) await new Promise<void>((resolve) => waiting.push(resolve));
    else active++;
    try {
      const file = store.assetPath(courseId, asset.id);
      const info =
        asset.info.width && asset.info.height ? asset.info : await probe(file, store.settings().ffprobePath);
      const frame = sourceFrame(info);
      const ratio = Math.min(1, 384 / Math.max(frame.width, frame.height));
      const w = Math.max(1, Math.round(frame.width * ratio)),
        h = Math.max(1, Math.round(frame.height * ratio));
      const end = Math.max(0, (info.durationMs ?? 0) - 120);
      const samples: Anchor[] = [];
      for (const ms of new Set([
        0,
        Math.round(end * 0.25),
        Math.round(end * 0.5),
        Math.round(end * 0.75),
        end,
      ])) {
        const { stdout } = await execFileAsync(
          ffmpeg,
          [
            '-nostdin',
            '-v',
            'error',
            '-ss',
            String(ms / 1000),
            ...actorInput(file, info.videoCodec),
            '-an',
            '-vf',
            'format=rgba,alphaextract,scale=' + w + ':' + h + ':flags=area',
            '-frames:v',
            '1',
            '-pix_fmt',
            'gray',
            '-f',
            'rawvideo',
            'pipe:1',
          ],
          { encoding: 'buffer', windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024 },
        );
        const sample = findAnchor(stdout, w, h, frame);
        if (sample) samples.push(sample);
      }
      if (!samples.length) return { frame };
      const heads = samples.flatMap((s) => (s.headWidth === undefined ? [] : [s.headWidth]));
      return {
        frame,
        anchor: {
          x: median(samples.map((s) => s.x)),
          top: median(samples.map((s) => s.top)),
          height: median(samples.map((s) => s.height)),
          headWidth: heads.length ? median(heads) : undefined,
        },
      };
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
  const promise = read().catch((error) => {
    measured.delete(key);
    throw error;
  });
  measured.set(key, promise);
  return promise;
}

export async function getMotionPlacement(
  store: WorkspaceStore,
  courseId: string,
  idle: Asset,
  motion: Asset,
  ffmpeg: string,
): Promise<MotionPlacement> {
  const [reference, source] = await Promise.all([
    measure(store, courseId, idle, ffmpeg),
    measure(store, courseId, motion, ffmpeg),
  ]);
  const canvas = reference.frame,
    frame = source.frame;
  const fit = fitPresenter(
    { x: 0, y: 0, w: canvas.width, h: canvas.height },
    { w: frame.width, h: frame.height },
  );
  const a = reference.anchor,
    b = source.anchor;
  if (!a || !b) return { canvas, rect: fit };
  const bodyScale = a.height / b.height;
  const headScale = a.headWidth && b.headWidth ? a.headWidth / b.headWidth : undefined;
  // If the shot crops the body differently, the matched head size is the useful reference.
  const scale = headScale && Math.abs(headScale / bodyScale - 1) > 0.07 ? headScale : bodyScale;
  const even = (v: number) => 2 * Math.round(v / 2);
  const rect = {
    x: even(a.x - scale * b.x),
    y: even(a.top - scale * b.top),
    w: Math.max(2, even(scale * frame.width)),
    h: Math.max(2, even(scale * frame.height)),
  };
  // Keep already registered assets in their original frame despite small stance changes.
  if (
    Math.abs(rect.w / fit.w - 1) < 0.025 &&
    Math.abs(rect.x - fit.x) < canvas.width * 0.015 &&
    Math.abs(rect.y - fit.y) < canvas.height * 0.015
  )
    return { canvas, rect: fit };
  return { canvas, rect };
}
