import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WorkspaceStore } from '../desktop/store';
import { newSlide, readyMotion, slideFingerprint } from '../shared/domain';
import { removeLibraryMotion } from '../shared/edit-timeline';
import type { MotionAsset } from '../shared/types';

function workspace(t: test.TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), 'mooc-speaker-'));
  const db = new WorkspaceStore(root);
  t.after(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  function video(id: string, content: string) {
    const file = path.join(root, 'video.webm');
    writeFileSync(file, content);
    return db.addAsset(id, file, 'video', { transparent: true, warnings: [], durationMs: 4000 });
  }
  const a = db.create('第七课').id, b = db.create('第八课').id;
  const idle = video(a, 'idle');
  const c = db.mutate(a, c => {
    c.speaker.name = '讲师';
    c.speaker.idleAssetId = idle.id;
  });
  const speaker = c.speaker.id;
  db.saveSpeaker(a, 'account');
  db.loadSpeaker(b, speaker, 'account');
  function add(id: string, name: string, fields: Partial<MotionAsset> = {}) {
    const asset = video(id, name);
    const m: MotionAsset = {
      id: randomUUID(), assetId: asset.id, name, idleHash: idle.sha256, preset: 'explain',
      reviewed: true, loopable: false, startPose: 'idle', endPose: 'idle', createdAt: new Date().toISOString(),
      h3Prompt: name, anchorMs: 1320, ...fields,
    };
    db.mutate(id, c => c.speaker.motions.push(m));
    return m;
  }
  const get = (id: string) => db.get(id).speaker.motions;
  return { root, db, a, b, speaker, idle, video, add, get };
}

test('approval shares one portable motion, settings follow the speaker and cues stay local', t => {
  const { root, db, a, b, speaker, add, get } = workspace(t);
  const pending = add(a, '轻展', { reviewed: false });
  db.saveSpeaker(a, 'account');
  assert.equal(get(b).length, 0);
  const draft = db.get(b);
  db.mutate(a, c => { c.speaker.motions[0].reviewed = true; });
  const other = get(b)[0];
  assert.equal(other.id, pending.id);
  assert.notEqual(other.assetId, pending.assetId);
  assert.ok(readyMotion(db.get(b), other));
  assert.equal(readFileSync(db.assetPath(b, other.assetId), 'utf8'), '轻展');
  draft.description = '未保存的讲稿修改';
  assert.equal(db.save(draft).speaker.motions[0].id, pending.id);
  const page = newSlide('例子');
  page.motionTrack = [{ id: randomUUID(), motionId: pending.id, startMs: 3800, anchorMs: 1320 }];
  const placed = db.mutate(b, c => c.slides.push(page));
  db.mutate(a, c => Object.assign(c.speaker.motions[0], { name: '改名', anchorMs: 1600 }));
  const peer = db.get(b);
  assert.equal(peer.speaker.motions[0].anchorMs, 1600);
  assert.equal(peer.speaker.motions[0].name, '改名');
  assert.deepEqual(peer.slides, placed.slides);
  assert.equal(slideFingerprint(peer, peer.slides[0], 'video'), slideFingerprint(placed, placed.slides[0], 'video'));
  const third = db.loadSpeaker(db.create('新课').id, speaker, 'account');
  assert.equal(third.speaker.motions[0].anchorMs, 1600);
  const archive = path.join(root, 'course.mooc');
  db.exportArchive(b, archive);
  const backup = new WorkspaceStore(path.join(root, 'other'));
  try {
    const restored = backup.importArchive(archive);
    assert.equal(readFileSync(backup.assetPath(restored.id, other.assetId), 'utf8'), '轻展');
  } finally { backup.close(); }
  db.archive(a);
  assert.equal(readFileSync(db.assetPath(b, other.assetId), 'utf8'), '轻展');
});

test('deleting shared gestures protects references, rolls back and does not resurrect on reloading', t => {
  const { db, a, b, speaker, add, get } = workspace(t);
  const m = add(a, '挥手');
  db.mutate(b, c => c.slides.push({ ...newSlide('保留'), motionId: m.id }));
  assert.throws(() => db.mutate(a, c => removeLibraryMotion(c, m.id)), /第八课.*正在使用/);
  assert.equal(get(a).length, 1);
  assert.equal(db.get(b).slides[0].motionId, m.id);
  db.mutate(b, c => removeLibraryMotion(c, m.id));
  assert.equal(get(a).length, 0);
  assert.equal(get(b).length, 0);
  assert.equal(db.loadSpeaker(a, speaker, 'account').speaker.motions.length, 0);
});

test('same names and independent accounts are isolated, idle-specific gestures follow compatible idle changes', t => {
  const { db, a, b, speaker, idle, video, add, get } = workspace(t);
  const other = db.create('另一账号').id;
  db.mutate(other, c => { c.speaker.id = speaker; c.speaker.name = '讲师'; });
  db.saveSpeaker(other, 'another');
  const namesake = db.create('同名讲师').id;
  db.mutate(namesake, c => { c.speaker.name = '讲师'; });
  db.saveSpeaker(namesake, 'account');
  const diff = video(b, 'new idle');
  db.mutate(b, c => { c.speaker.idleAssetId = diff.id; });
  const generated = add(a, '展开');
  const imported = add(a, '成品', { origin: 'local', idleHash: undefined, h3Prompt: undefined });
  assert.deepEqual(get(b).map(m => m.id), [imported.id]);
  assert.deepEqual(get(other), []);
  assert.deepEqual(get(namesake), []);
  db.mutate(b, c => { c.speaker.idleAssetId = c.assets.find(x => x.sha256 === idle.sha256)!.id; });
  assert.deepEqual(get(b).map(m => m.id), [imported.id, generated.id]);
  db.loadSpeaker(b, speaker, 'account');
  assert.equal(get(b).length, 2);
});

test('legacy profile snapshots are reconciled once without changing page edits or course order', t => {
  const { db, root, a, b, speaker, add, get } = workspace(t);
  const base = add(a, '原动作', { origin: 'local' });
  const before = db.mutate(b, c => c.slides.push({ ...newSlide('原页面'), motionId: base.id }));
  const newer = add(a, '新增');
  const stale = db.get(b);
  stale.speaker.motions = stale.speaker.motions.filter(m => m.id !== newer.id);
  stale.assets = before.assets;
  db.db.prepare('UPDATE courses SET data=? WHERE id=?').run(JSON.stringify(stale), b);
  db.db.exec("DELETE FROM speaker_links; DELETE FROM settings WHERE key='speaker-motions-v1';");
  const saved = JSON.parse((db.db.prepare('SELECT data FROM speakers WHERE id=?').get(speaker) as {data: string}).data);
  saved.profile.motions = saved.profile.motions.filter((m: MotionAsset) => m.id !== newer.id);
  db.db.prepare('UPDATE speakers SET data=? WHERE id=?').run(JSON.stringify(saved), speaker);
  const reopened = new WorkspaceStore(root);
  reopened.close();
  assert.equal(get(b).length, 2);
  assert.deepEqual(db.get(b).slides, before.slides);
  assert.equal(db.get(b).updatedAt, before.updatedAt);
  const revision = db.get(b).revision;
  new WorkspaceStore(root).close();
  assert.equal(db.get(b).revision, revision);
  assert.equal(db.loadSpeaker(db.create('下一课').id, speaker, 'account').speaker.motions.length, 2);
});

test('the first profile save links existing copies and a new lecture without leaking pending samples', t => {
  const { db, add, get } = workspace(t);
  const original = db.create('草稿');
  const copy = db.saveDraftCopy(original);
  const pending = add(original.id, '待验收', { reviewed: false });
  db.saveSpeaker(original.id, 'account');
  const ready = add(copy.id, '示意', { origin: 'local' });
  assert.deepEqual(get(original.id).map(m => m.id), [pending.id, ready.id]);
  assert.deepEqual(get(copy.id).map(m => m.id), [ready.id]);
  const third = db.loadSpeaker(db.create('新课').id, original.speaker.id, 'account');
  assert.deepEqual(third.speaker.motions.map(m => m.id), [ready.id]);
  assert.ok(!third.assets.some(a => a.sha256 === db.get(original.id).assets[0].sha256));
});
