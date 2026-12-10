import { useCallback, useMemo, useRef, useState } from 'react';
import type { Course } from '../shared/types';
import type { TimelinePage } from '../shared/edit-timeline';
import { compositionFor, readyMotion } from '../shared/domain';
import { motionJoinTiming, resolveTrack } from '../shared/motion-track';
import { api, isPreview } from './api';

type JoinedClip = { url: string; key: string };
// An undefined result is being prepared. A null IPC result allows the original preview.
export type MotionJoinPreviews = Record<string, JoinedClip | null | undefined>;

export function useMotionJoinPreviews(course: Course, pages: TimelinePage[]) {
  const idle = course.assets.find(
    (asset) => asset.id === course.speaker.idleAssetId && asset.info.transparent,
  );
  const plans = useMemo(() => {
    const entries = new Map<string, { cueId: string; key: string }[]>();
    if (isPreview || !idle) return entries;
    for (const [i, page] of pages.entries()) {
      const slide = course.slides[i];
      if (
        !slide.motionTrack?.length ||
        page.videoId ||
        slide.keepBackgroundAudio ||
        slide.videoModel === 'omnihuman-1.5' ||
        compositionFor(course, slide).layout === 'slides'
      )
        continue;
      try {
        const clips = resolveTrack(course, slide, page.voiceEnd - page.start);
        entries.set(
          slide.id,
          clips
            .filter((clip) => readyMotion(course, clip.motion))
            .map((clip) => ({
              cueId: clip.cue.id,
              key: JSON.stringify([
                course.id,
                slide.id,
                idle.id,
                clip.cue.id,
                clip.asset.id,
                clip.motion.origin,
                motionJoinTiming(clip),
              ]),
            })),
        );
      } catch {
        // Markers outside a shortened narration remain editable on the timeline.
      }
    }
    return entries;
  }, [course, pages, idle]);
  const [ready, setReady] = useState<Record<string, JoinedClip | null>>({});
  const requests = useRef(new Map<string, Promise<void>>());
  const prepareMotions = useCallback(
    async (slideId: string, active: () => boolean = () => true) => {
      const plan = plans.get(slideId);
      if (!plan?.length || !idle) return;
      const index = pages.findIndex((page) => page.id === slideId);
      const duration = pages[index].voiceEnd - pages[index].start;
      const track = course.slides[index].motionTrack!;
      for (const item of plan) {
        if (!active()) return;
        let task = requests.current.get(item.key);
        if (!task) {
          task = api
            .motionJoinPreview(course.id, slideId, item.cueId, duration, track, idle.id)
            .then((media) => setReady((old) => ({ ...old, [item.key]: media })))
            .catch((error) => {
              requests.current.delete(item.key);
              throw new Error(
                '本地动作衔接预览失败 · ' + (error instanceof Error ? error.message : String(error)),
              );
            });
          requests.current.set(item.key, task);
        }
        await task;
      }
    },
    [course, idle, pages, plans],
  );
  function previewsFor(slideId: string): MotionJoinPreviews {
    return Object.fromEntries((plans.get(slideId) ?? []).map(({ cueId, key }) => [cueId, ready[key]]));
  }
  return { prepareMotions, previewsFor };
}
