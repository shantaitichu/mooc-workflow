import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { tickSpacing, zoomScroll } from '../shared/timeline-view';

export function useTimelineView(
  origin: number,
  length: number,
  time: number,
  playing: boolean,
  scope: string,
) {
  const viewport = useRef<HTMLDivElement>(null);
  const axis = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ width: 600, left: 0 });
  const [zoom, setZoom] = useState(1);
  const pending = useRef<{ ratio: number; anchor: number } | undefined>(undefined);
  const ratio = Math.min(1, Math.max(0, (time - origin) / length));
  const maxZoom = Math.min(512, Math.max(8, 2 ** Math.ceil(Math.log2(length / 1200))));
  const scale = Math.min(maxZoom, zoom);
  const pixels = view.width * scale;
  const step = tickSpacing(length, pixels);
  const start = origin + (Math.max(0, view.left - view.width / 2) * length) / pixels;
  const end = origin + (Math.min(pixels, view.left + view.width * 1.5) * length) / pixels;
  const ticks: number[] = [];
  for (let at = Math.max(0, Math.floor((start - origin) / step)) * step; at <= end - origin; at += step)
    ticks.push(at + origin);

  function changeZoom(next: number, clientX?: number) {
    const v = viewport.current;
    if (!v) return;
    const target = Math.max(1, Math.min(next, maxZoom));
    if (target === scale) return;
    const x = ratio * v.scrollWidth - v.scrollLeft;
    const pointer = clientX !== undefined;
    const anchor = pointer
      ? clientX - v.getBoundingClientRect().left
      : x < 0 || x > v.clientWidth
        ? v.clientWidth / 2
        : x;
    pending.current = { ratio: pointer ? (v.scrollLeft + anchor) / v.scrollWidth : ratio, anchor };
    setZoom(target);
  }
  useLayoutEffect(() => {
    const v = viewport.current!;
    function measure() {
      const width = Math.max(1, v.clientWidth),
        left = v.scrollLeft;
      setView((prev) => (prev.left === left && prev.width === width ? prev : { left, width }));
    }
    const observer = new ResizeObserver(measure);
    observer.observe(v);
    v.addEventListener('scroll', measure);
    measure();
    return () => {
      observer.disconnect();
      v.removeEventListener('scroll', measure);
    };
  }, []);
  useLayoutEffect(() => {
    const v = viewport.current!;
    if (pending.current) {
      v.scrollLeft = zoomScroll(v.clientWidth, scale, pending.current.ratio, pending.current.anchor);
      pending.current = undefined;
    } else {
      const x = ratio * v.scrollWidth;
      if (x < v.scrollLeft || x > v.scrollLeft + v.clientWidth)
        v.scrollLeft = x - v.clientWidth * (playing ? 0.15 : 0.5);
    }
    setView((prev) => (prev.left === v.scrollLeft ? prev : { ...prev, left: v.scrollLeft }));
  }, [scale, ratio, scope, playing]);
  const wheelZoom = useRef(changeZoom);
  wheelZoom.current = changeZoom;
  useEffect(() => {
    const v = viewport.current!;
    function wheel(e: WheelEvent) {
      if (!(e.ctrlKey || e.metaKey) || !e.deltaY) return;
      e.preventDefault();
      wheelZoom.current(scale * (e.deltaY < 0 ? 2 : 0.5), e.clientX);
    }
    v.addEventListener('wheel', wheel, { passive: false });
    return () => v.removeEventListener('wheel', wheel);
  }, [scale]);
  function point(x: number) {
    const b = axis.current!.getBoundingClientRect();
    return origin + Math.min(length - 1, Math.max(0, (length * (x - b.left)) / Math.max(1, b.width)));
  }
  return { axis, viewport, zoom: scale, maxZoom, changeZoom, point, start, end, ticks, pixels, step };
}
