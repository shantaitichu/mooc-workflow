import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WorkspaceStore } from '../desktop/store';
import { Database } from '../server/database';
import { Billing, serializeJob } from '../server/billing';
import { Worker } from '../server/worker';
import { bootstrap } from '../server/auth';
import { ObjectStore } from '../server/objects';
import { createApp } from '../server/app';
import { pageSize, recordTask, taskTime } from '../shared/task-time';
import { cuePosition, tickSpacing, zoomScroll } from '../shared/timeline-view';
import { editTimeline } from '../shared/edit-timeline';
import { newCourse, newSlide, updateNarration } from '../shared/domain';
import type { LocalTask } from '../shared/types';

const task: LocalTask = {
  id: 'first',
  courseId: 'demo',
  label: '测试',
  status: 'running',
  progress: 0,
  message: '',
  createdAt: new Date(0).toISOString(),
};

test('timers advance live, freeze on all terminal paths and preserve missing historical times', () => {
  assert.equal(taskTime(task, 3661000), '运行时长 01:01:01');
  for (const status of ['completed', 'failed', 'cancelled'] as const) {
    const saved = recordTask({ ...task, status }, 4100);
    assert.equal(saved.durationMs, 4100);
    assert.equal(taskTime(saved, 8000), '运行时长 00:00:04');
    assert.equal(recordTask(saved, 50000).durationMs, 4100);
  }
  assert.equal(taskTime({ ...task, status: 'completed' }, 9000), '运行时长未记录');
  const legacy = serializeJob({
    status: 'succeeded',
    created_at: task.createdAt,
    updated_at: new Date(4000).toISOString(),
    input: '{}',
  });
  assert.equal(taskTime(legacy, 9000), '含排队耗时 00:00:04');
});

test('older tasks and versions remain accessible, interruption does not count downtime', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mooc-task-pages-'));
  let store = new WorkspaceStore(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let course = store.create('第一页');
  store.setTask({ ...task, createdAt: new Date(Date.now() - 2000).toISOString() });
  const recorded = store.runningTasks()[0].durationMs;
  for (let i = 0; i < 112; i++) {
    store.setTask({ ...task, id: String(i), status: 'completed' });
    course = store.save({ ...course, title: '第 ' + i + ' 次修改' });
  }
  assert.equal(store.history(course.id).length, 112);
  assert.equal(store.restoreVersion(course.id, 0).title, '第一页');
  assert.equal(store.taskPage(0).items.length, pageSize);
  assert.equal(store.taskPage(11).total, 113);
  assert.equal(store.runningTasks().length, 1);
  store.close();
  store = new WorkspaceStore(dir);
  const last = store.taskPage(11).items.at(-1)!;
  assert.equal(last.status, 'failed');
  assert.equal(last.durationMs, recorded);
  assert.equal(last.finishedAt, undefined);
  assert.equal(store.runningTasks().length, 0);
});

test('model jobs and ledger page past 200 rows and execution excludes queue delay', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mooc-server-pages-'));
  const db = new Database(':memory:');
  await db.initialize();
  await db.initialize();
  const email = 'test@example.com',
    password = crypto.randomUUID();
  await bootstrap(db, email, password);
  const objects = new ObjectStore(db, dir, 'http://localhost', crypto.randomUUID(), {});
  const app = createApp(db, objects, {});
  t.after(async () => {
    await app.close();
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { account, token } = (
    await app.inject({ method: 'POST', url: '/auth/login', payload: { email, password } })
  ).json();
  const get = async (url: string) =>
    (await app.inject({ url, headers: { authorization: 'Bearer ' + token } })).json();
  for (let n = 0; n < 215; n++) {
    const id = String(n).padStart(3, '0');
    const owner = n === 214 ? 'other' : account.id;
    const org = n === 214 ? 'other' : account.organizationId;
    await db.exec(
      'INSERT INTO jobs(id,user_id,organization_id,idempotency_key,quote_id,input,status,cost,created_at,updated_at) VALUES($1,$2,$3,$1,$1,$4,$5,0,$6,$6)',
      [
        id,
        owner,
        org,
        '{"kind":"speech","model":"index-tts2"}',
        n === 0 ? 'queued' : 'failed',
        task.createdAt,
      ],
    );
    await db.exec('INSERT INTO ledger VALUES($1,$2,$3,$1,$4,0,$5,$6)', [
      id,
      org,
      owner,
      'test',
      task.createdAt,
      'row',
    ]);
  }
  assert.equal((await get('/jobs')).length, 200);
  const last = await get('/jobs?page=21');
  assert.equal(last.total, 214);
  assert.deepEqual(
    last.items.map((j: { id: string }) => j.id),
    ['003', '002', '001', '000'],
  );
  const ledger = await get('/overview?ledgerPage=21');
  assert.equal(ledger.ledgerTotal, 214);
  assert.equal(ledger.ledger.length, 4);
  assert.equal((await get('/ledger?page=0')).length, 214);
  const worker = new Worker(db, new Billing(db), objects, {
    async submit() {
      throw new Error('test failure');
    },
    async poll() {
      throw new Error('unexpected');
    },
  });
  await worker.tick();
  const [job] = await db.query("SELECT * FROM jobs WHERE id='000'");
  const result = serializeJob(job);
  assert.equal(result.status, 'failed');
  assert.ok(result.startedAt && result.finishedAt && result.durationMs! >= 0 && result.durationMs! < 10000);
});

test('frame-relative snaps, shift override, zoom anchor and readable tick spacing', () => {
  const course = newCourse('测试');
  course.slides = [updateNarration(newSlide(), '第一句话。第二句话。', '')];
  const page = editTimeline(course)[0];
  const cut = page.voices[1].start;
  assert.equal(cuePosition(page, cut + 65, 0, 100).snapped, true);
  assert.equal(cuePosition(page, cut + 65, 0, 0).snapped, false);
  assert.equal(cuePosition(page, page.voiceEnd + 100, 0, 20).valid, false);
  assert.equal(zoomScroll(500, 4, 0.5, 100), 900);
  assert.equal(zoomScroll(500, 1, 0.5, 100), 0);
  for (const duration of [1000, 90000, 3600000])
    assert.ok((tickSpacing(duration, 800) * 800) / duration >= 82);
});
