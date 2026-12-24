import { workstationBusy } from '../shared/workstation-busy';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { copyFileSync, existsSync, readFileSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { priceMicros, readyMotion } from '../shared/domain';
import type { GenerationInput, CloudJob } from '../shared/types';
import {
  gestureModel,
  encodeGesture,
  validateGesture,
  gestureIssue,
} from '../server/plugins/local-presenter/minimax-motion';
import { WorkspaceStore } from '../desktop/store';
import { MediaEngine, probe } from '../desktop/media';
import { actorInput } from '../desktop/actor-video';
import { prepareGesturePreview } from '../desktop/motion-join';
import { GestureGenerator } from '../desktop/gesture';
import { run } from '../desktop/process';
import type { CloudClient } from '../desktop/cloud';

const valid: GenerationInput = {
  kind: 'motion',
  model: gestureModel,
  text: '双手展开',
  imageAssetId: randomUUID(),
  endImageAssetId: randomUUID(),
  durationMs: 4000,
  fingerprint: 'a'.repeat(64),
};
test('local H3 requires two frames and a short description and is isolated from paid motion', () => {
  validateGesture(valid);
  assert.equal(priceMicros(valid), 0);
  assert.ok(priceMicros({ ...valid, model: 'dreamactor-2.0' }) > 0);
  for (const patch of [
    { endImageAssetId: undefined },
    { audioAssetId: randomUUID() },
    { text: ' ' },
    { text: '啊'.repeat(301) },
    { durationMs: 4100 },
  ]) {
    assert.throws(() => validateGesture({ ...valid, ...patch }));
  }
  assert.match(gestureIssue({})!, /MINIMAX_H3_DIR/);
});

const tool = (name: string) =>
  process.env[name.toUpperCase() + '_PATH'] || path.resolve('resources/bin', name + '.exe');
const ff = tool('ffmpeg'),
  fp = tool('ffprobe');
const skip = ![ff, fp, path.resolve('resources/page-join/page-join.exe')].every((file) => existsSync(file));

test(
  'silent H3 take preserves both idle endpoints, needs approval and can be restored exactly once',
  { skip },
  async (t) => {
    const folder = mkdtempSync(path.join(tmpdir(), 'mooc-h3-'));
    const store = new WorkspaceStore(folder);
    t.after(() => {
      store.close();
      rmSync(folder, { recursive: true, force: true, maxRetries: 4 });
    });
    store.saveSettings({ ...store.settings(), ffmpegPath: ff, ffprobePath: fp });
    const { id } = store.create('测试');
    async function encode(target: string, idle: boolean) {
      const size = 128;
      const raw = Buffer.alloc(90 * size * size * 4);
      for (let n = 0; n < 90; n++)
        for (let y = 20; y < 120; y++) {
          const x0 = 38 + Math.round((idle ? 2 : 16) * Math.sin(n / 19));
          for (let x = x0; x < x0 + 48; x++) {
            raw.set([idle ? 170 : 72, 88 + n, 136, 255], 4 * ((n * size + y) * size + x));
          }
        }
      writeFileSync(path.join(folder, 'frames.rgba'), raw);
      writeFileSync(
        path.join(folder, 'frames.json'),
        JSON.stringify({ width: size, height: size, count: 90, canvas: [size, size] }),
      );
      const file = await encodeGesture(folder, ff, fp);
      copyFileSync(file, target);
      rmSync(file);
    }
    writeFileSync(path.join(folder, 'frames.json'), JSON.stringify({
      width: 512, height: 512, count: 90, canvas: [960, 960],
    }));
    writeFileSync(path.join(folder, 'frames.rgba'), Buffer.alloc(0));
    truncateSync(path.join(folder, 'frames.rgba'), 90 * 512 * 512 * 4);
    await assert.rejects(encodeGesture(folder, ff, fp), /原生 960/);
    const idlePath = path.join(folder, 'idle.webm'),
      result = path.join(folder, 'return.webm');
    await encode(idlePath, true);
    await encode(result, false);
    const idle = store.addAsset(id, idlePath, 'video', { ...(await probe(idlePath, fp)), transparent: true });
    const course = store.mutate(id, (c) => {
      c.speaker.idleAssetId = idle.id;
    });
    const sent: Buffer[] = [];
    const job: CloudJob = {
      id: randomUUID(),
      model: gestureModel,
      kind: 'motion',
      status: 'succeeded',
      fingerprint: '',
      costMicros: 0,
      createdAt: new Date().toISOString(),
      outputAssetId: randomUUID(),
    };
    const cloud = {
      async upload(file: string) {
        sent.push(readFileSync(file));
        return randomUUID();
      },
      async generate(
        input: GenerationInput,
        _budget: unknown,
        _signal: unknown,
        _status: unknown,
        accepted: (id: string) => void,
      ) {
        validateGesture(input);
        job.fingerprint = input.fingerprint;
        accepted(job.id);
        return job;
      },
      async download(_id: string, dest: string) {
        copyFileSync(result, dest);
      },
    } as unknown as CloudClient;
    const generator = new GestureGenerator(store, new MediaEngine(store), cloud);
    await generator.generate(
      {
        courseId: id,
        speakerId: course.speaker.id,
        idleId: idle.id,
        idleHash: idle.sha256,
        name: '展开',
        description: '双手向两侧展开再收回',
        take: randomUUID(),
      },
      new AbortController().signal,
      () => {},
    );
    assert.equal(sent.length, 2);
    assert.ok(!sent[0].equals(sent[1]));
    const motion = store.get(id).speaker.motions[0];
    assert.equal(motion.reviewed, false);
    assert.equal(motion.anchorMs, 2000);
    assert.ok(readyMotion(store.get(id), motion));
    const hashes = async (file: string) =>
      (await run(ff, ['-v', 'error', ...actorInput(file), '-f', 'framemd5', '-']))
        .split(/\r?\n/)
        .filter((l) => l && !l.startsWith('#'))
        .map((line) => line.split(',').at(-1));
    const a = await hashes(idlePath),
      b = await hashes(store.assetPath(id, motion.assetId));
    assert.equal(b.length, 100);
    assert.equal(a[0], b[0]);
    assert.equal(a[99], b[99]);
    assert.notEqual(a[50], b[50]);
    const rawFrames = await hashes(result);
    assert.equal(rawFrames.length, 100);
    assert.equal(rawFrames.filter((hash, i) => i && hash === rawFrames[i - 1]).length, 0);
    const preview = await prepareGesturePreview(store, id, motion.id, idle.id, ff);
    const continuous = await hashes(preview.file);
    assert.equal(continuous.length, 150);
    for (const i of [0, 24, 25, 26, 123, 124, 125, 149])
      assert.equal(continuous[i], a[i % 100], 'idle frame ' + i);
    assert.equal(continuous[75], b[50]);
    assert.equal((await prepareGesturePreview(store, id, motion.id, idle.id, ff)).key, preview.key);
    await assert.rejects(prepareGesturePreview(store, id, motion.id, randomUUID(), ff), /待机视频匹配/);
    assert.equal(store.get(id).speaker.motions.length, 1);
    await generator.restore(id, job);
    assert.equal(store.get(id).speaker.motions.length, 1);
    store.mutate(id, (c) => {
      c.speaker.motions = [];
      delete c.speaker.idleAssetId;
    });
    await assert.rejects(generator.restore(id, job), /待机已更换/);
    assert.equal(store.get(id).speaker.motions.length, 0);
  },
);

test('workstation updates wait for the whole page, even between model jobs', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'mooc-active-'));
  const store = new WorkspaceStore(path.join(root, 'workspace'));
  t.after(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const env = { MOOC_DATA_DIR: root };
  assert.equal(workstationBusy(root, env), false);
  const task = {
    id: randomUUID(),
    courseId: randomUUID(),
    label: '制作样片',
    createdAt: new Date().toISOString(),
    progress: 30,
    message: '合成',
  };
  store.setTask({ ...task, status: 'running' });
  assert.equal(workstationBusy(root, env), true);
  store.setTask({ ...task, status: 'completed' });
  assert.equal(workstationBusy(root, env), false);
});
