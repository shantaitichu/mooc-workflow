import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findTool, run } from '../desktop/process';
import { checkOutput, checkTrack, videoClock } from '../desktop/media-check';
import { MediaEngine } from '../desktop/media';
import { WorkspaceStore } from '../desktop/store';
import { lipCheckpoint } from '../desktop/render-cache';
import { preflight } from '../desktop/preflight';
import { writeFaceTrack, maskSize } from '../desktop/face-track';
import { newCourse, newSlide } from '../shared/domain';
import { pageDuration } from '../shared/media-time';
import { pinTools, pinnedTools } from '../shared/media-tools';

function temp(t: { after(fn: () => void): void }, beforeCleanup?: () => void) {
  const dir = mkdtempSync(path.join(tmpdir(), 'mooc-media-'));
  t.after(() => {
    beforeCleanup?.();
    rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  });
  return (name: string) => path.join(dir, name);
}
async function tool(name: string) {
  const packaged = path.resolve('resources/bin', name + '.exe');
  return findTool(name, process.env[name.toUpperCase() + '_PATH'] || (existsSync(packaged) ? packaged : ''));
}
const ff = await tool('ffmpeg'),
  probe = await tool('ffprobe');
const signal = new AbortController().signal;

test('lip checkpoint needs matching voice, settings, mask and output bytes', (t) => {
  const f = temp(t),
    result = f('result.mp4'),
    driver = f('performer.webm');
  writeFileSync(result, 'video');
  writeFileSync(driver, 'mask');
  const cache = lipCheckpoint(result, '', 'key');
  cache.save('job', { width: 960, height: 960 }, { file: driver, codec: 'vp9', loop: false });
  assert.equal(cache.load()?.jobId, 'job');
  assert.equal(lipCheckpoint(result, '', 'other').load(), undefined);
  writeFileSync(driver, 'other mask');
  assert.equal(cache.load(), undefined);
  writeFileSync(driver, 'mask');
  writeFileSync(result, 'partial');
  assert.equal(cache.load(), undefined);
});

test('moving lower face stays inside the original body and follows the detected speaker', (t) => {
  const file = temp(t)('mouth.gray');
  assert.equal(writeFaceTrack([], 3, file), false);
  assert.ok(
    writeFaceTrack(
      [
        [0, 0.35, 0.25, 0.2, 0.2],
        [5, 0.4, 0.25, 0.2, 0.2],
        [10, 0.45, 0.25, 0.2, 0.2],
      ],
      12,
      file,
    ),
  );
  const data = readFileSync(file);
  assert.equal(data.length, maskSize * maskSize * 12);
  for (let i = 0; i < 12; i++) {
    const row = (i * maskSize + 32) * maskSize;
    assert.equal(data[row + Math.floor(maskSize * (0.35 + 0.01 * Math.min(10, i)))], 255);
    assert.equal(data[row + 12], 0);
    assert.equal(data[row + 51 + maskSize * 45], 0);
  }
});

test('short 25 fps tracks are repaired only within two frames; oversized drift fails untouched', async (t) => {
  if (!ff || !probe) return t.skip('FFmpeg required');
  const file = temp(t)('clip.mp4');
  await run(ff, [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=96x96:r=25',
    '-frames:v',
    '23',
    '-c:v',
    'libx264',
    file,
  ]);
  assert.equal(await checkTrack(ff, probe, file, 1000, false, '片段', signal), true);
  assert.deepEqual(await videoClock(probe, file), { frames: 25, drift: 0 });
  assert.equal(await checkTrack(ff, probe, file, 1000, false, '片段', signal), false);
  await assert.rejects(checkTrack(ff, probe, file, 1120, false, '片段', signal), /超过两帧/);
  assert.deepEqual(await videoClock(probe, file), { frames: 25, drift: 0 });
});

test('preflight rejects missing source assets before synthesis', async (t) => {
  if (!ff || !probe) return t.skip('FFmpeg required');
  const f = temp(t, () => store.close()),
    store = new WorkspaceStore(f('ws'));
  store.saveSettings({ ...store.settings(), ffmpegPath: ff, ffprobePath: probe });
  const course = store.create('demo'),
    slide = newSlide('missing');
  slide.recordedAudioId = crypto.randomUUID();
  course.slides = [slide];
  await assert.rejects(preflight(store, course, slide, 'audio', new Map(), signal), /本页录音检查失败/);
});

test('44.1 kHz input, sample padding, page pauses and repeated AAC joins stay on the same clock', async (t) => {
  if (!ff || !probe) return t.skip('FFmpeg required');
  const f = temp(t, () => store.close()),
    store = new WorkspaceStore(f('ws'));
  store.saveSettings({ ...store.settings(), ffmpegPath: ff, ffprobePath: probe });
  const engine = new MediaEngine(store),
    audio = f('voice.wav'),
    page = f('voice-page.wav'),
    out = f('page.mp4');
  await run(ff, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=f=330:r=44100:d=0.435', audio]);
  const block = await engine.normalizeAudio(audio, f('speech.wav'), signal, 23);
  assert.equal(block.durationMs, pageDuration(435 + 23));
  const full = await engine.concatAudio([f('speech.wav'), f('speech.wav')], page, 125, signal);
  const ms = pageDuration(2 * block.durationMs! + 125);
  assert.equal(full.durationMs, ms);
  const course = newCourse('course'),
    slide = newSlide('page');
  course.composition.layout = 'slides';
  await engine.compose(course, slide, page, undefined, [], out, signal);
  await checkOutput(probe, out, ms);
  const target = f('course.mp4');
  await engine.concatVideo(Array(8).fill(out), target, signal);
  await checkOutput(probe, target, ms * 8);
  assert.deepEqual(await videoClock(probe, target), { frames: (ms * 8) / 40, drift: 0 });
  const original = readFileSync(target);
  await assert.rejects(engine.concatVideo([out, audio], target, signal));
  assert.deepEqual(readFileSync(target), original);
});

test('workstation tools are copied as a verified pair, independent of later path changes', async (t) => {
  if (!ff || !probe || process.platform !== 'win32') return t.skip('Windows standalone tools required');
  const root = temp(t)('');
  const pinned = pinTools(root, { FFMPEG_PATH: ff, FFPROBE_PATH: probe });
  assert.deepEqual(pinnedTools(root), pinned);
  assert.notEqual(pinned.FFMPEG_PATH, ff);
  // Windows can briefly hold the test executable open after its version check.
  for (let attempt = 0; ; attempt++) {
    try {
      writeFileSync(pinned.FFPROBE_PATH, 'broken');
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EBUSY' || attempt >= 20) throw error;
      await delay(250);
    }
  }
  assert.throws(() => pinnedTools(root), /校验失败/);
});
