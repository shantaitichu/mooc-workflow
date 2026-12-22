import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { actorInput, actorTrack, alphaEncode, matteInput, restoreDriverAlpha } from '../desktop/actor-video';
import { findTool, run } from '../desktop/process';

async function mediaTool(tool: 'ffmpeg' | 'ffprobe') {
  const packaged = path.resolve('resources/bin', tool + '.exe');
  const configured = process.env[tool.toUpperCase() + '_PATH'];
  return findTool(tool, configured || (existsSync(packaged) ? packaged : ''));
}

test('motion joins keep a continuous frame clock from driver through HeyGem alpha recovery', async (t) => {
  const ffmpeg = await mediaTool('ffmpeg');
  const ffprobe = await mediaTool('ffprobe');
  if (!ffmpeg || !ffprobe) return t.skip('FFmpeg and FFprobe required');
  const dir = mkdtempSync(path.join(tmpdir(), 'mooc-actor-clock-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = (name: string) => path.join(dir, name);
  const signal = new AbortController().signal;
  const total = 391;
  const duration = total * 40;
  const driver = file('performer.webm');
  const input = file('upload.mp4');
  const actor = file('actor.webm');
  const idle = file('idle.webm');
  const action = file('action.webm');

  // A moving subject is unnecessary here. Opposite mattes make even a single shifted frame visible.
  for (const [out, side] of [
    [idle, 'lt'],
    [action, 'gte'],
  ]) {
    await run(ffmpeg, [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=white:s=96x96:r=25',
      '-vf',
      `format=yuva420p,geq=lum=210:cb=128:cr=128:a='if(${side}(X,W/2),255,0)'`,
      '-frames:v',
      '244',
      ...alphaEncode,
      out,
    ]);
  }
  async function checkClock(video: string) {
    const info = JSON.parse(
      await run(ffprobe!, [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'frame=best_effort_timestamp_time:format=duration',
        '-of',
        'json',
        video,
      ]),
    );
    assert.equal(info.frames.length, total, path.basename(video) + ' frame count');
    for (const [i, frame] of info.frames.entries()) {
      assert.equal(
        Math.round(Number(frame.best_effort_timestamp_time) * 1000),
        i * 40,
        path.basename(video) + ' timestamp at frame ' + i,
      );
    }
    assert.equal(
      Math.round(Number(info.format.duration) * 1000),
      duration,
      path.basename(video) + ' duration',
    );
  }

  await actorTrack(
    ffmpeg,
    idle,
    9760,
    { width: 96, height: 96 },
    [
      { file: action, startMs: 4760, durationMs: 4000 },
      { file: action, startMs: 12880, durationMs: 2760 },
    ],
    duration,
    driver,
    signal,
    'vp9',
  );
  await checkClock(driver);
  await matteInput(ffmpeg, driver, input, 'vp9', undefined, signal);
  await checkClock(input);
  await restoreDriverAlpha(
    ffmpeg,
    input,
    { file: driver, loop: false, codec: 'vp9' },
    duration,
    actor,
    signal,
  );
  await checkClock(actor);
  const alpha = execFileSync(
    ffmpeg,
    [
      '-v',
      'error',
      ...actorInput(actor),
      '-vf',
      'alphaextract,crop=2:2:10:10',
      '-pix_fmt',
      'gray',
      '-f',
      'rawvideo',
      '-',
    ],
    { windowsHide: true },
  );
  assert.equal(alpha.length, total * 4);
  for (let i = 0; i < total; i++) {
    const isIdle = i < 119 || (i >= 219 && i < 322);
    assert.equal(alpha[i * 4] > 128, isIdle, 'alpha at frame ' + i);
  }
});
