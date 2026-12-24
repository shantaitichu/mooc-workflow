import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fingerprint, readyMotion } from '../shared/domain';
import { driverAperture } from '../shared/presenter-frame';
import type { Asset, MotionAsset } from '../shared/types';
import { actorInput, actorTrack, fitAction, idlePhaseFrame, nativeTrack, sourceFrame } from './actor-video';
import { probe } from './media';
import { getMotionPlacement } from './motion-placement';
import { run } from './process';
import type { WorkspaceStore } from './store';

type MotionWindow = {
  startMs: number;
  durationMs: number;
  sourceMs?: number;
  inMs?: number;
  /** Position of the gesture marker relative to this visible window, after timeline clipping. */
  anchorMs?: number;
};
type Prepared = { key: string; file: string };
const pending = new Map<string, Promise<Prepared>>();
const waiting: Array<() => void> = [];
let active = 0;

export function motionJoinPath(store: WorkspaceStore, courseId: string, key: string) {
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('动作衔接缓存标识无效。');
  return path.join(store.courseRoot(courseId), 'renders', 'motion-joins', key + '.webm');
}

// The preview and lip-sync driver read the same immutable file. It already includes the source
// time mapping and registration on the idle canvas, so neither consumer should apply them again.
export async function prepareMotionJoin(
  store: WorkspaceStore,
  courseId: string,
  idle: Asset,
  motion: MotionAsset,
  asset: Asset,
  clip: MotionWindow,
  ffmpeg: string,
  idleFile = store.assetPath(courseId, idle.id),
  rawGestureFile?: string,
): Promise<Prepared> {
  const motionFile = rawGestureFile ?? store.assetPath(courseId, asset.id);
  const info = (item: Asset, file: string) =>
    item.info.width && item.info.height && item.info.durationMs && item.info.videoCodec
      ? item.info
      : probe(file, store.settings().ffprobePath);
  const [ idleInfo, motionInfo ] = await Promise.all([
    idle.kind === 'image' ? probe(idleFile, store.settings().ffprobePath) : info(idle, idleFile),
    info(asset, motionFile),
  ]);
  const canvas = sourceFrame(idleInfo);
  const start = Math.round(clip.startMs / 40);
  const frames = Math.round((clip.startMs + clip.durationMs) / 40) - start;
  if (!idleInfo.durationMs || !Number.isInteger(frames) || frames < 1 || start < 0)
    throw new Error('动作的有效时间或待机时长无效。');
  const placement = motion.origin === 'local' && idle.kind === 'video'
    ? await getMotionPlacement(store, courseId, idle, asset, ffmpeg)
    : undefined;
  const crop = placement ? undefined : driverAperture(canvas, sourceFrame(motionInfo));
  // Remove the narrow native-resolution chroma fringe once, before
  // blending, leaving the original idle frames and all subsequent joins untouched.
  const cleanKey = rawGestureFile && motion.h3Prompt;
  const shrink = ',erosion=threshold0=0:threshold1=0:threshold2=0';
  const edge = cleanKey
    ? shrink + ',gblur=planes=8:sigma=0.7'
    : '';
  const spec = {
    ...canvas,
    frames,
    phaseFrame: idlePhaseFrame(start, idleInfo.durationMs),
    inMs: clip.inMs ?? 0,
    speed: clip.sourceMs ? Math.min(1, frames * 40 / clip.sourceMs) : 1,
    ...(motion.h3Prompt ? { gesture: true, joinVersion: 2 } : {}),
    anchor: clip.anchorMs == null ? null : Math.round(clip.anchorMs / 40),
    idleFilter: nativeTrack,
    motionFilter: fitAction(canvas, crop, placement) + edge,
  };
  const key = fingerprint({
    version: 1,
    idle: idle.sha256 || idle.id,
    motion: asset.sha256 || asset.id,
    idleCodec: idleInfo.videoCodec,
    motionCodec: motionInfo.videoCodec,
    ...spec,
  });
  const file = motionJoinPath(store, courseId, key);
  const result = { key, file };
  if (existsSync(file)) return result;
  const existing = pending.get(file);
  if (existing) return existing;
  const prepare = async () => {
    // A course can preload many cues. Limit concurrent optical flow and VP9 encoders.
    if (active < 2) active++;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      if (existsSync(file)) return result;
      const parent = path.dirname(file);
      mkdirSync(parent, { recursive: true });
      const dir = mkdtempSync(path.join(parent, '.building-'));
      try {
        const config = path.join(dir, 'input.json');
        const output = path.join(dir, 'motion.webm');
        writeFileSync(config, JSON.stringify({
          kind: 'motion-join', ...spec, ffmpeg, output,
          idleInput: actorInput(idleFile, idleInfo.videoCodec),
          motionInput: actorInput(motionFile, motionInfo.videoCodec),
        }));
        const helper = [
          process.resourcesPath && path.join(process.resourcesPath, 'resources'),
          path.resolve('resources'),
        ].filter(Boolean).map((root) => path.join(root!, 'page-join', 'page-join.exe')).find(existsSync);
        if (!helper) throw new Error('缺少本地动作衔接组件，请运行 npm run setup:joins 或使用完整客户端。');
        await run(helper, [config], { timeoutMs: 900000 });
        if (!existsSync(file)) renameSync(output, file);
        return result;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    } finally {
      const resume = waiting.shift();
      if (resume) resume();
      else active--;
    }
  };
  const job = prepare().finally(() => pending.delete(file));
  pending.set(file, job);
  return job;
}



// Place the gesture on a six-second idle track using production's phase and
// timing. The preview never changes the four-second asset or its cue offsets.
export async function prepareGesturePreview(
  store: WorkspaceStore, courseId: string, motionId: string, idleId: string, ffmpeg: string,
): Promise<Prepared> {
  const course = store.get(courseId);
  const motion = course.speaker.motions.find(m => m.id === motionId);
  const idle = course.assets.find(a => a.id === idleId && a.id === course.speaker.idleAssetId);
  const action = course.assets.find(a => a.id === motion?.assetId);
  if (!motion?.h3Prompt || !readyMotion(course, motion) || action?.info.durationMs !== 4000 ||
      !idle?.info.durationMs || idle.kind !== 'video' || !idle.info.transparent)
    throw new Error('请先保存并确认动作与当前待机视频匹配。');
  const startMs = 1000, durationMs = 4000, totalMs = 6000;
  const joined = await prepareMotionJoin(store, courseId, idle, motion, action,
    { startMs, durationMs, anchorMs: motion.anchorMs ?? 2000 }, ffmpeg);
  const key = fingerprint({ kind: 'gesture-preview', joined: joined.key, startMs, totalMs });
  const file = motionJoinPath(store, courseId, key);
  if (existsSync(file)) return { key, file };
  const current = pending.get(file);
  if (current) return current;
  const generate = async () => {
    const dir = mkdtempSync(path.join(path.dirname(file), '.preview-'));
    try {
      const temp = path.join(dir, 'preview.webm');
      await actorTrack(ffmpeg, store.assetPath(courseId, idle.id), idle.info.durationMs!,
        sourceFrame(idle.info), [{ file: joined.file, codec: 'vp9', startMs, durationMs }],
        totalMs, temp, undefined, idle.info.videoCodec);
      if (!existsSync(file)) renameSync(temp, file);
      return { key, file };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const job = generate().finally(() => pending.delete(file));
  pending.set(file, job);
  return job;
}
