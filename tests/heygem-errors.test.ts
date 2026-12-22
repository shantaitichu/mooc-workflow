import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { heyGemError } from '../server/plugins/local-presenter/index';
import { TaskFailure } from '../src/TaskFailure';

const trace = 'python.exe 执行失败 (1)：[TransDhTask init]\r\nTraceback (most recent call last):\r\n' +
  '  File "local-model.py", line 148, in heygem\r\n'.repeat(24);

test('the CUDA cause and next step fit in a stored HeyGem failure', () => {
  const result = heyGemError(new Error(trace + 'RuntimeError: No CUDA GPUs are available\r\n'));
  const saved = result.message.slice(0, 500);
  assert.match(saved, /口型.*CUDA/);
  assert.match(saved, /nvidia-smi/);
  assert.match(saved, /复用已有配音/);
  assert.doesNotMatch(saved, /Traceback/);
});

test('low memory, other Python exceptions and timeouts retain different explanations', () => {
  const memory = heyGemError(new Error(trace + 'torch.OutOfMemoryError: CUDA out of memory.'));
  assert.match(memory.message, /显存不足/);
  assert.doesNotMatch(memory.message, /驱动/);
  const other = heyGemError(new Error(trace + 'RuntimeError: HeyGem returned no video: face not found'));
  assert.match(other.message, /face not found/);
  const timeout = new Error('处理超时，请检查素材或工具配置。');
  assert.equal(heyGemError(timeout), timeout);
});

test('incomplete historical logs keep the page title and raw details without assuming a cause', () => {
  const old = '质心：' + trace.slice(0, 500);
  const html = renderToStaticMarkup(TaskFailure({ message: old }));
  assert.match(html, /质心：HeyGem 口型模型初始化失败/);
  assert.match(html, /<details>.*查看原始报错.*<pre>.*TransDhTask init/s);
  assert.doesNotMatch(html, /未检测到可用/);
  const motion = '动作「抬手示意」起点超出本页配音，请移动或删除该标记。';
  assert.equal(TaskFailure({ message: motion }), motion);
  const batch = old + '\n下一页：' + motion;
  assert.equal(TaskFailure({ message: batch }), batch);
});
