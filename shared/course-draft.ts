import { canonical } from './domain';
import type { Course, SpeakerProfile } from './types';

export const draftConflict = '课程有无法自动合并的更改';

// Refresh results without advancing the revision the editor actually started from.
export function withProgress(draft: Course, latest: Course): Course {
  const sameSpeaker = draft.speaker.id === latest.speaker.id;
  return {
    ...draft,
    assets: latest.assets,
    artifacts: latest.artifacts,
    batches: latest.batches,
    speaker: {
      ...draft.speaker,
      voiceIds: sameSpeaker ? latest.speaker.voiceIds : {},
      voiceSignatures: sameSpeaker ? latest.speaker.voiceSignatures : undefined,
    },
  };
}

function conflict(): never {
  throw new Error(draftConflict + '，当前编辑尚未保存。');
}

function pick<T>(base: T, draft: T, latest: T): T {
  const before = canonical(base);
  const saved = canonical(latest);
  if (saved === before) return draft;
  const edited = canonical(draft);
  if (edited === before || edited === saved) return latest;
  return conflict();
}

// Page order matters. Merge edits to different pages or motions, but never
// splice together two versions of one page's script, captions and segment IDs.
function mergeItems<T extends { id: string }>(base: T[], draft: T[], latest: T[]): T[] {
  const ids = (rows: T[]) => rows.map(row => row.id);
  const order = pick(ids(base), ids(draft), ids(latest));
  const index = (rows: T[]) => {
    const map = new Map(rows.map(row => [row.id, row]));
    if (map.size !== rows.length) conflict();
    return map;
  };
  const original = index(base), edited = index(draft), saved = index(latest);
  for (const id of original.keys()) {
    // A deletion must not silently discard an edit on the other side.
    if (!edited.has(id) || !saved.has(id)) pick(original.get(id), edited.get(id), saved.get(id));
  }
  return order.map(id => pick(original.get(id), edited.get(id), saved.get(id)) ?? conflict());
}

function profile({ motions, voiceIds, voiceSignatures, ...editable }: SpeakerProfile) {
  return editable;
}

export function mergeCourse(base: Course | undefined, draft: Course, latest: Course): Course {
  if (!base || base.id !== draft.id || latest.id !== draft.id ||
      base.revision !== draft.revision || latest.revision <= draft.revision ||
      base.speaker.id !== latest.speaker.id || base.speaker.id !== draft.speaker.id) conflict();
  return {
    ...latest,
    title: pick(base.title, draft.title, latest.title),
    description: pick(base.description, draft.description, latest.description),
    speech: pick(base.speech, draft.speech, latest.speech),
    composition: pick(base.composition, draft.composition, latest.composition),
    layoutPresets: pick(base.layoutPresets, draft.layoutPresets, latest.layoutPresets),
    localWeights: pick(base.localWeights, draft.localWeights, latest.localWeights),
    slides: mergeItems(base.slides, draft.slides, latest.slides),
    speaker: {
      ...pick(profile(base.speaker), profile(draft.speaker), profile(latest.speaker)),
      voiceIds: latest.speaker.voiceIds,
      voiceSignatures: latest.speaker.voiceSignatures,
      motions: mergeItems(base.speaker.motions, draft.speaker.motions, latest.speaker.motions),
    },
  };
}
