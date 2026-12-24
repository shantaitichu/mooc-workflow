import fs from 'node:fs';
import p from 'node:path';
import assert from 'node:assert/strict';
import { _electron } from 'playwright';
import { WorkspaceStore } from '../desktop/store';
import { makeBatch } from '../shared/production-batches';
import { newSlide, updateNarration, defaultComposition } from '../shared/domain';
import { tmpdir } from 'node:os';
// Run after npm run build, with node --import tsx tests/workbench.e2e.mts
const root = fs.realpathSync(tmpdir());
const data = fs.mkdtempSync(p.join(root, 'mooc-ui-'));
const store = new WorkspaceStore(p.join(data, 'workspace'));
store.saveSettings({ ...store.settings(), cloudUrl: 'http://127.0.0.1:1' });
for (let i = 0; i < 14; i++) store.create('课程 ' + i);
const c = store.create('牛顿力学 · 第六课');
c.slides = Array.from({ length: 26 }, (_, i) =>
  updateNarration(
    newSlide('第' + (i + 1) + '讲 质心和重力'),
    (i === 0 ? '第一句。第二句。第三句。第四句。第五句。第六句。第七句。' : '') +
      '这个例子介绍物体受力和状态。',
    '',
  ),
);
c.composition.layout = 'pip';
for (let j = 1; j <= 14; j++) {
  const id = crypto.randomUUID();
  c.speaker.motions.push({
    id,
    name: '示意动作' + j,
    assetId: id,
    reviewed: true,
    origin: 'local',
    preset: 'explain',
    loopable: false,
    startPose: 'idle',
    endPose: 'idle',
    createdAt: new Date().toISOString(),
    anchorMs: 0,
  });
  c.assets.push({
    id,
    kind: 'video',
    info: { transparent: true, durationMs: 800, warnings: [] },
    relativePath: 'assets/placeholder.webm',
    sha256: '0'.repeat(64),
    name: '动作' + j,
    createdAt: new Date().toISOString(),
  });
}
c.batches = Array.from({ length: 15 }, (_, i) =>
  makeBatch(c, c.slides, crypto.randomUUID(), new Date().toISOString(), '第' + (i + 1) + '次'),
);
c.batches![14].pages[0].durationMs = 65320;
store.save(c, true);
store.setSecret(
  'layout-library',
  JSON.stringify(
    Array.from({ length: 13 }, (_, i) => ({
      id: crypto.randomUUID(),
      name: '测试版式' + i,
      settings: defaultComposition,
    })),
  ),
);
for (let i = 0; i < 113; i++)
  store.setTask({
    id: crypto.randomUUID(),
    courseId: c.id,
    slideId: c.slides[0].id,
    label: '制作样片 ' + (i + 1),
    status: i % 2 ? 'completed' : 'failed',
    progress: 100,
    createdAt: new Date(Date.now() - 65000).toISOString(),
    message: '操作已结束',
  });
store.close();
const app = await _electron.launch({
  args: ['.'],
  env: { ...process.env, MOOC_DATA_DIR: data, MOOC_HEADLESS: '1', MOOC_DEV_URL: '' },
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(9500);
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.webContents.setBackgroundThrottling(false);
    w.setContentSize(1490, 1000);
  });
  const errors: string[] = [];
  page.on('pageerror', (e) => {
    errors.push(e.message);
    console.log('error', e.message.slice(0, 170));
  });
  const btn = (name: string) => page.getByRole('button', { name, exact: true });
  const sel = (s: string) => page.locator(s);
  const wait = async () =>
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.getByRole('heading', { name: c.title, exact: true }).waitFor();
  await btn('课程下一页').click();
  assert.equal(await page.getByLabel('切换课程').inputValue(), c.id);
  await btn('课程上一页').click();
  await page.getByLabel('选择第 1 页', { exact: true }).check();
  await btn('课件页面下一页').click();
  assert.equal(await sel('.slide-number').first().innerText(), '09');
  await page.getByLabel('选择第 10 页', { exact: true }).check();
  await btn('课件页面上一页').click();
  assert(await page.getByLabel('选择第 1 页', { exact: true }).isChecked());
  await btn('本页口播下一页').click();
  assert.equal(await sel('.segment-index').first().innerText(), '7');
  await btn('画面设置').click();
  await btn('共享版式下一页').click();
  assert(await btn('测试版式6').isVisible());
  console.log('PASS deck, global marking, selections, voice, shared layouts');
  await btn('制作任务').click();
  await sel('.task-time').first().waitFor();
  assert.equal(await sel('.task-time').count(), 10);
  assert.match(await sel('.task-time').first().innerText(), /00:01:0/);
  const jump = page.getByLabel('制作任务页码', { exact: true });
  await jump.fill('12');
  await jump.press('Enter');
  await page.getByRole('heading', { name: '制作样片 1', exact: true }).waitFor();
  assert.equal(await sel('.task-time').count(), 3);

  await btn('批次页面下一页').click();
  assert.match(await sel('.batch-page strong').first().innerText(), /第 9 页/);
  await btn('生成批次下一页').click();
  const scope = sel('.batch-tools select').first();
  await scope.selectOption(c.batches![1].id);
  assert.match(await sel('.batch-page strong').first().innerText(), /第 1 页/);
  await btn('生成批次上一页').click();
  await scope.selectOption(c.batches![14].id);
  await page.getByText('本页耗时 00:01:05').waitFor();
  await sel('.batch-tools select').last().selectOption('complete');
  await page.getByText('没有符合筛选条件的页面。').waitFor();
  console.log('PASS 113 tasks and durations, batch filter, page and index');
  await btn('课程制作').click();
  await btn('剪辑动作下一页').click();
  await btn('示意动作7').waitFor();
  await btn('剪辑动作上一页').click();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1230, 840));
  await wait();
  assert(
    await sel('.edit-toolbar').evaluate((el) => el.clientHeight < 100 && el.scrollWidth <= el.clientWidth),
  );
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1490, 1000));
  await wait();
  await btn('展开剪辑工作台').click();
  await wait();
  await page.getByLabel('时间轴范围').selectOption('page');
  await wait();
  await sel('.edit-console').scrollIntoViewIfNeeded();
  await wait();
  const box = async (s: string) => {
    const r = await sel(s).first().boundingBox();
    assert(r);
    return r;
  };
  const ruler = await box('.edit-ruler');
  await page.mouse.click(ruler.x + ruler.width * 0.25, ruler.y + 8);
  await wait();
  const pos = Number(await sel('.edit-ruler').getAttribute('aria-valuenow'));
  assert(pos > 0);
  await btn('播放预览').click();
  await page.waitForFunction(
    (initial) => Number(document.querySelector('.edit-ruler')!.getAttribute('aria-valuenow')) > initial + 160,
    pos,
  );
  await btn('播放预览').click();
  await page.mouse.click(ruler.x + ruler.width * 0.25, ruler.y + 8);
  await wait();
  await page.mouse.move(ruler.x + ruler.width * 0.25, ruler.y + 8);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -100);
  await page.keyboard.up('Control');
  await page.getByText('2×', { exact: true }).waitFor();
  await wait();
  assert(Math.abs((await box('.edit-playhead')).x - (ruler.x + ruler.width * 0.25)) < 6);
  console.log('PASS play, pause and cursor zoom');
  await btn('还原缩放').click();
  await wait();
  await btn('放大时间轴').click();
  await wait();
  assert.equal(await sel('.zoom-reset').innerText(), '2×');
  assert(Math.abs((await box('.edit-playhead')).x - (ruler.x + ruler.width * 0.25)) < 6);
  await btn('还原缩放').click();
  await wait();
  await btn('示意动作1').click();
  await wait();
  assert.equal(await sel('.motion-event').count(), 1);
  const move = async (s: string, x: number, y: number) => {
    const r = await box(s);
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 9 });
    await wait();
    assert.equal(await sel('.drop-position').count(), 1);
    await page.mouse.up();
    await wait();
  };
  let b = await box('.motion-rail');
  await move('.motion-event', b.x + b.width * 0.56, b.y + 17);
  assert(Math.abs((await box('.motion-event')).x - (b.x + b.width * 0.56)) < 17);
  await btn('撤销剪辑').click();
  await wait();
  assert(Math.abs((await box('.motion-event')).x - (b.x + b.width * 0.25)) < 17);
  await btn('重做剪辑').click();
  await wait();
  await sel('.motion-event').click();
  await page.keyboard.press('Delete');
  await wait();
  assert.equal(await sel('.motion-event').count(), 0);
  const voice = await box('.voice-lane');
  await move('.voice-lane button', voice.x + voice.width * 0.85, voice.y + 20);
  assert.match(await sel('.voice-lane button').first().innerText(), /第二句/);
  await btn('撤销剪辑').click();
  await page.getByLabel('时间轴范围').selectOption('course');
  await wait();
  const main = await box('.video-lane');
  await move('.video-lane button', main.x + main.width * 0.7, main.y + 18);
  assert.match((await sel('.video-lane button').first().getAttribute('title')) ?? '', /第2讲/);
  await btn('撤销剪辑').click();
  await wait();
  for (let i = 0; i < 4; i++) await btn('放大时间轴').click();
  await wait();
  assert((await sel('.video-lane button').count()) < 10);

  console.log('PASS drag page/voice/motion, undo, redo, zoom, windowing, delete');
  await btn('讲师档案').click();
  await btn('导入动态待机视频').waitFor();
  assert.equal(await sel('.lecturer-media .media-tile').count(), 3);
  assert.doesNotMatch(await sel('.secondary-page').innerText(), /人物动作视频|选段/);
  await btn('动作素材').click();
  await btn('导入成品动作').waitFor();
  assert.doesNotMatch(await sel('.secondary-page').innerText(), /人物动作视频|选段|描述生成动作/);
  assert.deepEqual(errors, []);
} finally {
  await app
    .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.destroy()))
    .catch(() => {});
  await app.close().catch(() => {});
  if (p.dirname(fs.realpathSync(data)) === root && p.basename(data).startsWith('mooc-ui-'))
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
