import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

export type Clip = { kind: 'page' | 'voice' | 'cue' | 'asset'; id: string; page?: string; offset?: number };
export type DropPoint = {
  at: number;
  dest: string;
  before?: string;
  label: string;
  error?: string;
  anchor?: boolean;
};

export function useTrackDrag(
  viewport: RefObject<HTMLDivElement | null>,
  locate: (clip: Clip, x: number, shift: boolean) => DropPoint,
  commit: (clip: Clip, target: DropPoint) => void,
  stop: () => void,
) {
  const [preview, setPreview] = useState<DropPoint>();
  const actions = useRef({ locate, commit });
  actions.current = { locate, commit };
  const cleanup = useRef<() => void>(() => {});
  const suppressClick = useRef(false);
  useEffect(() => () => cleanup.current(), []);

  function start(event: ReactPointerEvent<HTMLButtonElement>, clip: Clip) {
    if (event.button !== 0 || !event.isPrimary || !viewport.current) return;
    cleanup.current();
    suppressClick.current = false;
    const v = viewport.current;
    const panel = v.closest<HTMLElement>('.edit-console')!;
    const lane = v.querySelector<HTMLElement>(
      clip.kind === 'page' ? '.video-lane' : clip.kind === 'voice' ? '.voice-lane' : '.motion-rail',
    )!;
    const { pointerId, clientX: fromX, clientY: fromY } = event;
    let pointer = event.nativeEvent,
      moving = false,
      frame = 0;
    function target() {
      const rect = v.getBoundingClientRect(),
        row = lane.getBoundingClientRect();
      if (
        pointer.clientY < row.top - 8 ||
        pointer.clientY > row.bottom + 8 ||
        pointer.clientX < rect.left - 24 ||
        pointer.clientX > rect.right + 24
      )
        return;
      return actions.current.locate(
        clip,
        Math.max(rect.left, Math.min(rect.right, pointer.clientX)),
        pointer.shiftKey,
      );
    }
    function update() {
      frame = 0;
      const rect = v.getBoundingClientRect();
      const edge = Math.min(46, rect.width / 6);
      const dx = pointer.clientX - rect.left;
      const scroll = dx < edge ? dx - edge : dx > rect.width - edge ? dx - rect.width + edge : 0;
      const last = v.scrollLeft;
      if (scroll && dx >= -24 && dx <= rect.width + 24)
        v.scrollLeft += Math.max(-22, Math.min(22, scroll * 0.48));
      setPreview(target());
      if (v.scrollLeft !== last) frame = requestAnimationFrame(update);
    }
    function move(e: PointerEvent) {
      if (e.pointerId !== pointerId) return;
      if (!moving) {
        if (Math.hypot(e.clientX - fromX, e.clientY - fromY) < 4) return;
        moving = true;
        stop();
        panel.setPointerCapture(pointerId);
        panel.classList.add('dragging-clip');
      }
      pointer = e;
      if (!frame) frame = requestAnimationFrame(update);
    }
    function cancel() {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key);
      window.removeEventListener('blur', cancel);
      panel.classList.remove('dragging-clip');
      if (panel.hasPointerCapture(pointerId)) panel.releasePointerCapture(pointerId);
      if (moving) {
        suppressClick.current = true;
        window.setTimeout(() => {
          suppressClick.current = false;
        }, 0);
        setPreview(undefined);
      }
      cleanup.current = () => {};
    }
    function finish(e: PointerEvent) {
      if (e.pointerId !== pointerId) return;
      pointer = e;
      const drop = moving && target();
      cancel();
      if (drop) actions.current.commit(clip, drop);
    }
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') cancel();
    }
    cleanup.current = cancel;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key);
    window.addEventListener('blur', cancel);
  }
  return { start, preview, suppressClick };
}
