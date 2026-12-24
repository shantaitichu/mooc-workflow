// Run after npm run setup:joins and npm run build. No model or account required.
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright';
import { WorkspaceStore } from '../desktop/store';
import { encodeGesture } from '../server/plugins/local-presenter/minimax-motion';
import { probe } from '../desktop/media';

const root = realpathSync(tmpdir());
const data = mkdtempSync(path.join(root, 'mooc-gesture-preview-'));
const dir = path.join(data, 'workspace');
const store = new WorkspaceStore(dir);
const ff = path.resolve('resources/bin/ffmpeg.exe');
const fp = path.resolve('resources/bin/ffprobe.exe');
store.saveSettings({ ...store.settings(), ffmpegPath: ff, ffprobePath: fp, cloudUrl: 'http://127.0.0.1:1' });
store.setSecret('local-models:' + store.settings().cloudUrl, JSON.stringify([
  { id: 'minimax-h3-local', name: 'MiniMax H3', available: true },
  { id: 'heygem-local', name: 'HeyGem', available: true },
]));
const course = store.create('衔接预览');
const size = 128, count = 90;
const raw = Buffer.alloc(count * size * size * 4);
for (let i = 0; i < count; i++) {
  for (let y = 15; y < 120; y++) {
    for (let x = 30; x < 90; x++) raw.set([100, i + 50, 130, 255], 4 * ((i * size + y) * size + x));
  }
}
writeFileSync(path.join(data, 'frames.rgba'), raw);
writeFileSync(path.join(data, 'frames.json'), JSON.stringify({ width: size, height: size, canvas: [size, size], count }));
const clip = await encodeGesture(data, ff, fp);
const asset = store.addAsset(course.id, clip, 'video', { ...await probe(clip, fp), transparent: true });
// Existing projects can still have source footage and saved selections, even with no idle set.
const legacyCut = { id: crypto.randomUUID(), sourceId: asset.id, name: '旧版手势选段', startMs: 0, endMs: 800 };
store.mutate(course.id, c => {
  c.speaker.videoAssetId = asset.id;
  c.speaker.savedCuts = [legacyCut];
  c.speaker.motions.push({
    id: crypto.randomUUID(), name: '展开', assetId: asset.id, idleHash: asset.sha256, h3Prompt: '双手展开',
    reviewed: false, preset: 'explain', loopable: false, startPose: 'idle', endPose: 'idle', createdAt: c.createdAt,
  });
});
store.saveSpeaker(course.id, 'local');
const sibling = store.loadSpeaker(store.create('同一讲师的另一节课').id, course.speaker.id, 'local');
assert.equal(sibling.speaker.motions.length, 0);
store.mutate(sibling.id, c => { c.speaker.idleAssetId = c.speaker.videoAssetId; });
store.close();
const app = await _electron.launch({
  args: ['.'], env: { ...process.env, MOOC_DATA_DIR: data, MOOC_HEADLESS: '1', MOOC_DEV_URL: '' },
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const noCutEditor = async () => {
    assert.doesNotMatch(await page.locator('.secondary-page').innerText(), /人物动作视频|选段|去动作素材剪辑/);
  };
  const switchCourse = page.getByLabel('切换课程');
  await switchCourse.selectOption(course.id);
  await button('动作素材').click();
  await button('先设置透明待机视频').waitFor();
  await noCutEditor();
  await button('先设置透明待机视频').click();
  await button('导入动态待机视频').waitFor();
  assert.deepEqual(await page.locator('.lecturer-media h3').allTextContents(), ['人物照片', '动态待机视频', '音色参考']);
  await noCutEditor();
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
  }, clip);
  await button('导入动态待机视频').click();
  await button('去生成动作').click();
  await page.getByRole('heading', { name: '描述生成动作' }).waitFor();
  await noCutEditor();
  await page.getByLabel('动作描述').fill('双手轻展收回');
  await button('预览待机衔接').click();
  const preview = page.getByRole('dialog', { name: '待机衔接预览' });
  await preview.locator('video').waitFor();
  await page.waitForFunction(() => {
    const video = document.querySelector<HTMLVideoElement>('dialog[open] video');
    return video && video.duration === 6 && !video.loop && video.currentTime > 0;
  });
  await preview.getByRole('button', { name: '关闭' }).click();
  await button('验收并加入动作库').click();
  await button('验收并加入动作库').waitFor({ state: 'hidden' });
  await button('预览待机衔接').click();
  await preview.locator('video').waitFor();
  assert.equal(await preview.locator('video').count(), 1);
  await preview.getByRole('button', { name: '关闭' }).click();
  const anchor = page.getByLabel('动作关键帧（素材内秒）');
  await anchor.fill('1.23');
  await anchor.press('Enter');
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('.motion-anchor input')?.value === '1.24');
  await button('导入成品动作').click();
  await page.getByText('片段已加入动作库。').waitFor();
  await switchCourse.selectOption(sibling.id);
  await page.getByText('片段已加入动作库。').waitFor({ state: 'hidden' });
  await page.getByRole('heading', { name: /讲师动作库.*2 段/ }).waitFor();
  assert.equal(await page.getByLabel('动作关键帧（素材内秒）').first().inputValue(), '1.24');
  await button('预览待机衔接').click();
  await preview.locator('video').waitFor();
  await preview.getByRole('button', { name: '关闭' }).click();
  const check = new WorkspaceStore(dir);
  try {
    const saved = check.get(course.id).speaker;
    assert.equal(saved.videoAssetId, asset.id);
    assert.deepEqual(saved.savedCuts, [legacyCut]);
    assert.ok(saved.idleAssetId);
    assert.ok(saved.motions.some(m => m.h3Prompt && m.reviewed && m.anchorMs === 1240));
    assert.ok(saved.motions.some(m => m.origin === 'local' && m.reviewed));
  } finally {
    check.close();
  }
  console.log('PASS idle import, no cut editor, preserved legacy data, gesture preview, acceptance, anchor and direct import');
} finally {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {});
  await app.close().catch(() => {});
  if (path.dirname(realpathSync(data)) === root && path.basename(data).startsWith('mooc-gesture-preview-'))
    rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
