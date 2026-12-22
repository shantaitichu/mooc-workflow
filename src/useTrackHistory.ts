import { useMemo, useRef } from 'react';
import type { Course } from '../shared/types';

type Slides = Course['slides'];
interface Step {
  before: Slides;
  after: Slides;
}

// Store only slide edits. Refuse to replace an intervening script or layout change.
export function useTrackHistory(course: Course, update: (edit: (c: Course) => void) => void) {
  const undo = useRef<Step[]>([]),
    redo = useRef<Step[]>([]);
  const slides = course.slides;
  const valid = useMemo(() => {
    const matches = (expected?: Slides) =>
      !!expected && (expected === slides || JSON.stringify(expected) === JSON.stringify(slides));
    return { undo: matches(undo.current.at(-1)?.after), redo: matches(redo.current.at(-1)?.before) };
  }, [slides]);
  function write(next: Slides) {
    update((c) => {
      c.slides = structuredClone(next);
    });
  }
  function edit(change: (c: Course) => void) {
    const after = structuredClone(slides);
    change({ ...course, slides: after });
    if (JSON.stringify(slides) === JSON.stringify(after)) return;
    if (!valid.undo) undo.current = [];
    undo.current = [...undo.current.slice(-19), { before: slides, after }];
    redo.current = [];
    write(after);
  }
  function step(direction: 'undo' | 'redo') {
    if (!valid[direction]) return;
    const back = direction === 'undo';
    const entry = (back ? undo : redo).current.pop()!;
    (back ? redo : undo).current.push(entry);
    write(back ? entry.before : entry.after);
  }
  return { edit, step, valid };
}
