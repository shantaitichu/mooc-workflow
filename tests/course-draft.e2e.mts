// Run after npm run build with node --import tsx tests/course-draft.e2e.mts.
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright';
import { WorkspaceStore } from '../desktop/store';
import { newSlide, updateNarration } from '../shared/domain';

const root = realpathSync(tmpdir());
const data = mkdtempSync(path.join(root, 'mooc-conflict-'));
const store = new WorkspaceStore(path.join(data, 'workspace'));
store.saveSettings({ ...store.settings(), cloudUrl: 'http://127.0.0.1:1' });
const course = store.create('保存测试');
course.slides.push(newSlide('第一页'));
store.save(course);
const app = await _electron.launch({
  args: ['.'],
  env: { ...process.env, MOOC_DATA_DIR: data, MOOC_HEADLESS: '1', MOOC_DEV_URL: '' },
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  const script = page.getByLabel('本页讲稿', { exact: true });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await script.fill('第一次编辑');
  store.mutate(course.id, c => { c.speaker.voiceIds = { 'index-tts2': 'job' }; });
  await button('保存').click();
  await page.getByText('已保存到本地', { exact: true }).waitFor();
  assert.equal(store.get(course.id).slides[0].spokenText, '第一次编辑');
  assert.equal(store.get(course.id).speaker.voiceIds['index-tts2'], 'job');
  await script.fill('保存在副本的内容');
  store.mutate(course.id, c => { c.slides[0] = updateNarration(c.slides[0], '另一窗口的内容'); });
  // Simulate the normal notification while a draft is open.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('mooc:changed'));
  await button('保存').click();
  await button('继续编辑').click();
  assert.equal(await script.inputValue(), '保存在副本的内容');
  await button('保存').click();
  await button('另存为副本').click();
  await page.getByText('已保存到本地', { exact: true }).waitFor();
  assert.equal(store.get(course.id).slides[0].spokenText, '另一窗口的内容');
  assert.equal(store.list().find(c => c.id !== course.id)?.slides[0].spokenText, '保存在副本的内容');
  await Promise.all([
    page.waitForEvent('close'),
    app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); }),
  ]);
  console.log('PASS normal save during background work, conflict, return to edit, save copy, native close');
} finally {
  store.close();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {});
  await app.close().catch(() => {});
  if (path.dirname(realpathSync(data)) === root && path.basename(data).startsWith('mooc-conflict-'))
    rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
