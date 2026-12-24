import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WorkspaceStore } from '../desktop/store';
import { withProgress } from '../shared/course-draft';
import { newSlide, updateNarration } from '../shared/domain';
import { makeBatch } from '../shared/production-batches';
import { courseSchema } from '../shared/validation';
import type { Course } from '../shared/types';

function setup(t: test.TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), 'mooc-drafts-'));
  const store = new WorkspaceStore(root);
  t.after(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const course = store.create('课程');
  course.slides = [newSlide('a'), newSlide('b')];
  const draft = store.save(course);
  const file = path.join(root, 'test.webm');
  writeFileSync(file, 'clip');
  return { store, draft, file };
}

test('script survives a job, asset import, new H3 motion and refresh while dirty', t => {
  const { store, draft, file } = setup(t);
  draft.slides[0] = updateNarration(draft.slides[0], '编辑中的讲稿');
  draft.slides[1].compositionOverride = { presenterScale: 31 };
  const asset = store.addAsset(draft.id, file, 'video');
  const latest = store.mutate(draft.id, c => {
    c.speaker.voiceIds = { 'index-tts2': 'current' };
    c.speaker.voiceSignatures = { 'index-tts2': 'signature' };
    c.speaker.motions.push({
      id: crypto.randomUUID(), assetId: asset.id, name: '新动作', h3Prompt: '展开双手',
      preset: 'explain', reviewed: false, loopable: false, startPose: 'idle', endPose: 'idle',
      createdAt: c.createdAt,
    });
    c.batches = [makeBatch(c, c.slides, crypto.randomUUID(), c.createdAt, '样片')];
    c.artifacts.push({
      id: crypto.randomUUID(), slideId: c.slides[0].id, stage: 'composition', model: 'local',
      fingerprint: 'a'.repeat(64), assetId: asset.id, durationMs: 1000, createdAt: c.createdAt,
    });
  });
  const refreshed = withProgress(draft, latest);
  assert.equal(refreshed.revision, draft.revision);
  const incoming = courseSchema.parse(refreshed) as Course;
  incoming.speaker.voiceIds = {};
  incoming.assets = [];
  incoming.artifacts = [];
  const saved = store.save(incoming);
  assert.equal(saved.revision, latest.revision + 1);
  assert.deepEqual(saved.slides, draft.slides);
  assert.deepEqual(saved.speaker, latest.speaker);
  assert.deepEqual(saved.assets, latest.assets);
  assert.deepEqual(saved.batches, store.get(saved.id).batches);
  assert.equal(saved.batches?.length, 1);
  assert.equal(saved.artifacts.length, 1);
});

test('concurrent edits to different pages and a rename merge; stale background writes fail', t => {
  const { store, draft } = setup(t);
  const other = store.get(draft.id);
  other.title = '已改名';
  other.slides[1].title = '第二页';
  store.save(other);
  draft.slides[0].title = '第一页';
  assert.throws(() => store.save(draft, true), /后台写入已取消/);
  const saved = store.save(draft);
  assert.equal(saved.title, '已改名');
  assert.deepEqual(saved.slides.map(s => s.title), ['第一页', '第二页']);
});

test('same page conflict can be saved independently with the stored assets only', t => {
  const { store, draft, file } = setup(t);
  const asset = store.addAsset(draft.id, file, 'video');
  store.mutate(draft.id, c => { c.slides[0].title = '其他窗口'; });
  draft.slides[0].title = '草稿';
  draft.assets = [{ ...asset, relativePath: '../test.webm' }];
  const current = store.get(draft.id);
  assert.throws(() => store.save(draft), /无法自动合并/);
  const copy = store.saveDraftCopy(draft);
  assert.notEqual(copy.id, draft.id);
  assert.equal(store.get(copy.id).slides[0].title, '草稿');
  assert.deepEqual(store.get(draft.id), current);
  assert.equal(readFileSync(store.assetPath(copy.id, asset.id), 'utf8'), 'clip');
  assert.notEqual(store.assetPath(copy.id, asset.id), store.assetPath(draft.id, asset.id));
});

test('missing base or delete versus edit never overwrites the newer version; failed copy leaves no course', t => {
  const { store, draft, file } = setup(t);
  const asset = store.addAsset(draft.id, file, 'video');
  store.mutate(draft.id, c => { c.slides.shift(); });
  draft.slides[0].title = '保留我';
  assert.throws(() => store.save(draft), /无法自动合并/);
  assert.throws(() => store.save({ ...draft, revision: 500 }), /无法自动合并/);
  rmSync(store.assetPath(draft.id, asset.id));
  const current = store.list();
  assert.throws(() => store.saveDraftCopy(draft), /ENOENT/);
  assert.deepEqual(store.list(), current);
  assert.equal(draft.slides[0].title, '保留我');
  assert.ok(existsSync(store.courseRoot(draft.id)));
});
