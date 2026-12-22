import type { TimelinePage } from './edit-timeline';
import { lastMotionFrameMs, snapMs } from './motion-track';

export function tickSpacing(length: number, pixels: number) {
  const min = (length * 82) / Math.max(pixels, 1);
  const units = [40, 80, 200, 400, 1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000, 300000, 600000];
  return units.find((step) => step >= min) ?? Math.ceil(min / 600000) * 600000;
}

export function zoomScroll(width: number, zoom: number, ratio: number, anchor: number) {
  return Math.max(0, Math.min(width * (zoom - 1), ratio * width * zoom - anchor));
}

// Snap against the destination page's frame grid. Page starts need not be multiples of 40 ms.
export function cuePosition(page: TimelinePage, ms: number, cursor: number, tolerance: number) {
  const limit = lastMotionFrameMs(page.voiceEnd - page.start);
  let at = snapMs(ms - page.start);
  let nearest = Math.min(250, tolerance);
  let snapped = false;
  if (tolerance > 0) {
    for (const target of [cursor, page.start, ...page.voices.map((v) => v.start)]) {
      if (target < page.start || target >= page.voiceEnd) continue;
      const point = snapMs(target - page.start);
      const distance = Math.abs(point - (ms - page.start));
      if (point <= limit && distance <= nearest) {
        nearest = distance;
        at = point;
        snapped = true;
      }
    }
  }
  return { at: page.start + at, snapped, valid: at <= limit && at < page.voiceEnd - page.start };
}
