import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { renameSync, rmSync } from 'node:fs';
import { fps, frameMs, maxFrameDrift, nearestFrames } from '../shared/media-time';
import { actorInput, trackEncode } from './actor-video';
import { run } from './process';

// Inspect the video packets themselves. A longer audio stream can obscure a short video in format.duration.
export async function videoClock(probe: string, file: string, signal?: AbortSignal) {
  const text = await run(
    probe,
    ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', file],
    { signal },
  );
  const times = text
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => Math.round(Number(line.split(',')[0]) * 1000))
    .sort((a, b) => a - b);
  if (!times.length || times.some((x) => !Number.isFinite(x))) throw new Error('视频没有可用的帧时间戳。');
  const drift = Math.max(...times.map((ms, i) => Math.abs(ms - i * frameMs)));
  return { frames: times.length, drift };
}

// Only intermediate 25 fps files produced by this pipeline may be repaired.
// Never stretch imported footage, rewrite the narration or hide a missing section.
export async function checkTrack(
  ffmpeg: string,
  probe: string,
  file: string,
  ms: number,
  alpha: boolean,
  label: string,
  signal: AbortSignal,
) {
  const expected = nearestFrames(ms);
  const { frames, drift } = await videoClock(probe, file, signal);
  const metadata = async (f: string) =>
    Number(
      (
        await run(probe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', f], {
          signal,
        })
      ).trim(),
    ) * 1000;
  const duration = await metadata(file);
  if (frames === expected && drift <= 1 && Math.abs(duration - expected * frameMs) <= 1) return false;
  const message =
    label +
    '与口播不匹配。需要 ' +
    expected +
    ' 帧，实际 ' +
    frames +
    ' 帧，最大时间偏差 ' +
    drift +
    ' 毫秒。';
  if (Math.abs(frames - expected) > maxFrameDrift || drift > maxFrameDrift * frameMs)
    throw new Error(message + '超过两帧的自动修正范围，请检查素材或重新生成人物视频。');
  const ext = path.extname(file);
  const stage = path.join(path.dirname(file), randomUUID() + ext);
  try {
    await run(
      ffmpeg,
      [
        '-nostdin',
        '-v',
        'error',
        ...(alpha ? actorInput(file) : ['-i', file]),
        '-vf',
        'settb=1/' + fps + ',setpts=N,tpad=stop_mode=clone:stop=' + maxFrameDrift,
        '-frames:v',
        String(expected),
        ...(alpha
          ? trackEncode
          : [
              '-an',
              '-r:v',
              String(fps),
              '-fps_mode:v',
              'cfr',
              '-c:v',
              'libx264',
              '-preset',
              'veryfast',
              '-crf',
              '12',
              '-pix_fmt',
              'yuv420p',
            ]),
        stage,
      ],
      { signal, timeoutMs: 900000 },
    );
    const fixed = await videoClock(probe, stage, signal);
    if (
      fixed.frames !== expected ||
      fixed.drift > 1 ||
      Math.abs((await metadata(stage)) - expected * frameMs) > 1
    )
      throw new Error(message + '修正后校验未通过。');
    renameSync(stage, file);
    return true;
  } finally {
    rmSync(stage, { force: true });
  }
}

export async function checkOutput(probe: string, file: string, expectedMs: number, signal?: AbortSignal) {
  const data = JSON.parse(
    await run(
      probe,
      [
        '-v',
        'error',
        '-count_packets',
        '-show_entries',
        'stream=codec_type,codec_name,width,height,start_time,duration,nb_read_packets,sample_rate,avg_frame_rate',
        '-of',
        'json',
        file,
      ],
      { signal, timeoutMs: 600000 },
    ),
  );
  const v = data.streams.find((s: { codec_type: string }) => s.codec_type === 'video');
  const a = data.streams.find((s: { codec_type: string }) => s.codec_type === 'audio');
  if (
    !v ||
    !a ||
    v.width !== 1920 ||
    v.height !== 1080 ||
    v.codec_name !== 'h264' ||
    a.codec_name !== 'aac' ||
    Number(a.sample_rate) !== 48000
  )
    throw new Error('成片缺少有效的 1080p 视频轨或 48 kHz 音轨。');
  const videoMs = Number(v.duration) * 1000,
    audioMs = Number(a.duration) * 1000;
  if (!(
    Math.abs(videoMs - expectedMs) <= 1 &&
    Math.abs(audioMs - expectedMs) <= frameMs &&
    Math.abs(Number(v.start_time)) <= 0.001 &&
    Math.abs(Number(a.start_time)) <= 0.025 &&
    Number(v.nb_read_packets) === nearestFrames(expectedMs) &&
    v.avg_frame_rate === '25/1'
  ))
    throw new Error(
      '成片时长校验失败。预计 ' +
        expectedMs +
        ' 毫秒，视频 ' +
        Math.round(videoMs) +
        ' 毫秒，音频 ' +
        Math.round(audioMs) +
        ' 毫秒。',
    );
}
