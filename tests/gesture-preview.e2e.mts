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
store.mutate(course.id, c => {
  c.speaker.idleAssetId = asset.id;
  c.speaker.motions.push({
    id: crypto.randomUUID(), name: '展开', assetId: asset.id, idleHash: asset.sha256, h3Prompt: '双手展开',
    reviewed: false, preset: 'explain', loopable: false, startPose: 'idle', endPose: 'idle', createdAt: c.createdAt,
  });
});
store.close();
const app = await _electron.launch({
  args: ['.'], env: { ...process.env, MOOC_DATA_DIR: data, MOOC_HEADLESS: '1', MOOC_DEV_URL: '' },
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('动作素材').click();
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
  console.log('PASS preview from pending and available, six-second playback and close');
} finally {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {});
  await app.close().catch(() => {});
  if (path.dirname(realpathSync(data)) === root && path.basename(data).startsWith('mooc-gesture-preview-'))
    rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
