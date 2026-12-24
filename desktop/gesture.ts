import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { Asset, CloudJob, Course, MotionAsset } from '../shared/types';
import { fingerprint } from '../shared/domain';
import { fileDigest } from '../shared/media-tools';
import { actorInput, hasMatte, nativeTrack } from './actor-video';
import { probe, type MediaEngine } from './media';
import { prepareMotionJoin } from './motion-join';
import { videoClock } from './media-check';
import type { CloudClient } from './cloud';
import type { WorkspaceStore } from './store';
import { run } from './process';

export type Gesture = {
  courseId: string;
  speakerId: string;
  idleId: string;
  idleHash: string;
  name: string;
  description: string;
  take: string;
};

export function checkSpeaker(course: Course, request: Gesture) {
  const idle = course.assets.find((a) => a.id === course.speaker.idleAssetId);
  if (
    course.id !== request.courseId ||
    course.speaker.id !== request.speakerId ||
    !idle ||
    idle.id !== request.idleId ||
    idle.sha256 !== request.idleHash ||
    !idle.info.transparent
  )
    throw new Error('讲师或待机已更换，请在原课程恢复相同讲师和待机后，再从模型任务中恢复动作。');
  if (course.speaker.motions.length >= 100) throw new Error('动作库已满，请先移除不再使用的动作。');
  return idle;
}

export async function gestureKeys(
  ffmpeg: string,
  file: string,
  idle: Asset,
  dir: string,
  signal: AbortSignal,
) {
  if (
    idle.kind !== 'video' ||
    !idle.info.transparent ||
    !idle.info.durationMs ||
    fileDigest(file) !== idle.sha256
  )
    throw new Error('请重新导入完整的透明待机视频。');
  const files = [];
  for (const [n, name] of [
    [0, 'first'],
    [99, 'last'],
  ] as const) {
    const dest = path.join(dir, name + '.png');
    await run(
      ffmpeg,
      [
        '-nostdin',
        '-v',
        'error',
        '-stream_loop',
        '-1',
        ...actorInput(file, idle.info.videoCodec),
        '-vf',
        nativeTrack + ',trim=start_frame=' + n + ',format=rgba',
        '-frames:v',
        '1',
        dest,
      ],
      { signal },
    );
    files.push(dest);
  }
  return files;
}

export class GestureGenerator {
  constructor(
    readonly store: WorkspaceStore,
    readonly media: MediaEngine,
    readonly cloud: CloudClient,
  ) {}
  async generate(request: Gesture, signal: AbortSignal, progress: (msg: string, value: number) => void) {
    const idle = checkSpeaker(this.store.get(request.courseId), request);
    const dir = mkdtempSync(path.join(tmpdir(), 'mooc-keys-'));
    try {
      const [start, end] = await gestureKeys(
        await this.media.ffmpeg(),
        this.store.assetPath(request.courseId, idle.id),
        idle,
        dir,
        signal,
      );
      const imageAssetId = await this.cloud.upload(start, '待机首帧');
      const endImageAssetId = await this.cloud.upload(end, '待机尾帧');
      signal.throwIfAborted();
      const job = await this.cloud.generate(
        {
          kind: 'motion',
          model: 'minimax-h3-local',
          imageAssetId,
          endImageAssetId,
          durationMs: 4000,
          text: request.description,
          fingerprint: fingerprint(request),
        },
        { micros: 0 },
        signal,
        (msg, fraction) => progress(msg, fraction ?? 0.05),
        (id) => this.store.setRemote('h3:' + id, JSON.stringify(request), request.courseId),
      );
      signal.throwIfAborted();
      progress('检查透明背景，衔接待机首尾帧', 0.9);
      await this.restore(request.courseId, job, signal);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  async restore(courseId: string, job: CloudJob, signal = new AbortController().signal) {
    const binding = this.store.remote('h3:' + job.id);
    if (
      !binding ||
      job.model !== 'minimax-h3-local' ||
      job.kind !== 'motion' ||
      job.status !== 'succeeded' ||
      !job.outputAssetId
    )
      throw new Error('找不到与当前任务匹配的 MiniMax H3 动作记录。');
    const request = JSON.parse(binding) as Gesture;
    if (request.courseId !== courseId || fingerprint(request) !== job.fingerprint)
      throw new Error('请在生成此动作的原课程中恢复。');
    const course = this.store.get(courseId),
      sourceClip = 'h3:' + job.id;
    if (course.speaker.motions.some((m) => m.sourceClip === sourceClip)) return;
    const idle = checkSpeaker(course, request);
    const dir = mkdtempSync(path.join(tmpdir(), 'mooc-gesture-'));
    try {
      const file = path.join(dir, 'generated.webm'),
        ffmpeg = await this.media.ffmpeg();
      await this.cloud.download(job.outputAssetId, file);
      signal.throwIfAborted();
      const tool = this.store.settings().ffprobePath || 'ffprobe';
      async function inspect(video: string) {
        const info = await probe(video, tool);
        const clock = await videoClock(tool, video, signal);
        if (
          info.videoCodec !== 'vp9' ||
          info.hasAudio ||
          info.durationMs !== 4000 ||
          clock.frames !== 100 ||
          clock.drift > 1 ||
          !(await hasMatte(ffmpeg, video, 4000))
        )
          throw new Error('动作长度、帧率或透明背景不符合要求。');
        return { ...info, transparent: true };
      }
      const info = await inspect(file);
      const createdAt = new Date().toISOString();
      const raw: Asset = {
        id: randomUUID(),
        relativePath: '',
        sha256: fileDigest(file),
        kind: 'video',
        info,
        name: request.name,
        createdAt,
      };
      const motion: MotionAsset = {
        id: randomUUID(),
        assetId: raw.id,
        preset: 'explain',
        name: request.name,
        h3Prompt: request.description,
        sourceClip,
        reviewed: false,
        loopable: false,
        idleHash: idle.sha256,
        anchorMs: 2000,
        startPose: '动态待机',
        endPose: '动态待机',
        createdAt,
      };
      const idleFile = this.store.assetPath(courseId, idle.id);
      if (fileDigest(idleFile) !== request.idleHash) throw new Error('待机文件内容已改变，无法衔接。');
      const joined = await prepareMotionJoin(
        this.store,
        courseId,
        idle,
        motion,
        raw,
        { startMs: 0, durationMs: 4000, anchorMs: 2000 },
        ffmpeg,
        idleFile,
        file,
      );
      const checked = await inspect(joined.file);
      signal.throwIfAborted();
      checkSpeaker(this.store.get(courseId), request);
      const asset = this.store.addAsset(courseId, joined.file, 'video', checked, request.name + '.webm');
      this.store.mutate(courseId, (c) => {
        if (c.speaker.motions.some((m) => m.sourceClip === sourceClip)) return;
        checkSpeaker(c, request);
        c.speaker.motions.push({ ...motion, assetId: asset.id });
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
