import { closeSync, openSync, writeSync } from 'node:fs';
import { run } from './process';

export const maskSize = 128;
type Box = [number, number, number, number, number];
const median = (x: number[]) => x.sort((a, b) => a - b)[Math.floor(x.length / 2)];

// Smooth detector jitter, interpolate at 25 fps and feather only the lower face.
// Never replace hands, clothes or background with pixels from a retimed black canvas.
export function writeFaceTrack(boxes: Box[], count: number, file: string) {
  if (!boxes.length) return false;
  const typical = median(boxes.map((b) => b[3]));
  const detections = boxes.filter((b) => b[3] > typical * 0.6 && b[3] < typical * 1.6);
  const track = detections.map((b, i) => {
    if (!i || i === detections.length - 1) return b;
    const near = detections.slice(Math.max(0, i - 1), i + 2);
    return [b[0], ...[1, 2, 3, 4].map((j) => median(near.map((x) => x[j])))];
  });
  const mask = Buffer.alloc(maskSize * maskSize);
  const fd = openSync(file, 'wx');
  try {
    let k = 0;
    for (let n = 0; n < count; n++) {
      while (k + 1 < track.length && track[k + 1][0] <= n) k++;
      const a = track[k],
        b = track[k + 1] ?? a;
      const t = Math.max(0, (n - a[0]) / Math.max(1, b[0] - a[0]));
      const value = (j: number) => maskSize * (a[j] + (b[j] - a[j]) * t);
      const cx = value(1),
        cy = value(2),
        rx = value(3) * 0.375,
        ry = value(4) * 0.25;
      mask.fill(0);
      for (let y = Math.max(0, Math.floor(cy - ry)); y < Math.min(maskSize, cy + ry); y++) {
        for (let x = Math.max(0, Math.floor(cx - rx)); x < Math.min(maskSize, cx + rx); x++) {
          const d = ((x + 0.5 - cx) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2;
          const u = Math.max(0, Math.min(1, (1 - d) / 0.64));
          mask[y * maskSize + x] = Math.round(255 * u * u * (3 - 2 * u));
        }
      }
      writeSync(fd, mask);
    }
  } finally {
    closeSync(fd);
  }
  return true;
}
export async function faceTrack(video: string, count: number, output: string, signal: AbortSignal) {
  const { MOOC_FACE_PYTHON: python, MOOC_FACE_SCRIPT: script } = process.env;
  if (!python || !script) return false;
  const result = await run(python, ['-I', script, video, String(count)], { signal, timeoutMs: 300000 });
  return writeFaceTrack(JSON.parse(result), count, output);
}
