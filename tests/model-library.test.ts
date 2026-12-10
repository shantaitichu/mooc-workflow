import assert from 'node:assert/strict';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ModelLibrary } from '../server/plugins/local-presenter/model-library';
import { newCourse, newSlide, slideFingerprint, speechVoiceKey, updateNarration, withLocalPresenter } from '../shared/domain';
import { batchCourse, makeBatch } from '../shared/production-batches';
import { courseSchema } from '../shared/validation';

test('model selection survives renames and rejects replaced or wrong-family weights', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mooc-models-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const library = new ModelLibrary(dir);
  const { families } = await library.list();
  assert.deepEqual(families.map(f => f.model), ['index-tts2', 'heygem-local']);
  const file = (name: string) => path.join(dir, families[0].folder, name);
  await Promise.all([
    writeFile(file('voice.pth'), 'first'), writeFile(file('copy.pth'), 'first'),
    writeFile(file('other.pth.part'), 'second'), writeFile(file('empty.pth'), ''),
  ]);
  const [catalog, concurrent] = await Promise.all([library.list(), library.list()]);
  assert.deepEqual(catalog, concurrent);
  assert.equal(catalog.families[0].weights.length, 1);
  const { id } = catalog.families[0].weights[0];
  await rm(file('copy.pth'));
  await rename(file('voice.pth'), file('new-name.pth'));
  assert.equal(await library.resolve('index-tts2', id), file('new-name.pth'));
  await assert.rejects(library.resolve('heygem-local', id), /找不到/);
  await writeFile(file('new-name.pth'), 'different');
  await assert.rejects(library.resolve('index-tts2', id), /找不到/);
  assert.notEqual((await library.list()).families[0].weights[0].id, id);
});

test('course weights invalidate dependent outputs and keep batch selections', () => {
  const course = newCourse('权重切换');
  course.slides = [updateNarration(newSlide(), '欢迎。')];
  const current = withLocalPresenter(course);
  current.speaker.voiceAssetId = crypto.randomUUID();
  const slide = current.slides[0];
  const old = makeBatch(current, [slide], 'old', '', '');
  delete old.settings.localWeights;
  const audio = slideFingerprint(current, slide, 'audio');
  const video = slideFingerprint(current, slide, 'video');
  const preview = speechVoiceKey(current, 'index-tts2');
  current.localWeights = { 'heygem-local': 'a'.repeat(64) };
  assert.equal(slideFingerprint(current, slide, 'audio'), audio);
  assert.notEqual(slideFingerprint(current, slide, 'video'), video);
  current.localWeights['index-tts2'] = 'b'.repeat(64);
  assert.notEqual(slideFingerprint(current, slide, 'audio'), audio);
  assert.notEqual(speechVoiceKey(current, 'index-tts2'), preview);
  assert.deepEqual(courseSchema.parse(current).localWeights, current.localWeights);
  const batch = makeBatch(current, [slide], 'new', '', '');
  current.localWeights = {};
  assert.equal(slideFingerprint(batchCourse(current, old), slide, 'video'), video);
  assert.equal(batchCourse(current, batch).localWeights?.['index-tts2'], 'b'.repeat(64));
  assert.equal(slideFingerprint(current, slide, 'video'), video);
});
