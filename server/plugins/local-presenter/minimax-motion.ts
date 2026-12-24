import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomInt } from 'node:crypto';
import { statSync, readFileSync } from 'node:fs';
import { stat, writeFile, readFile } from 'node:fs/promises';
import { run } from '../../../desktop/process';
import { hasMatte } from '../../../desktop/actor-video';
import { videoClock } from '../../../desktop/media-check';
import { probe } from '../../../desktop/media';
import type { GenerationInput } from '../../../shared/types';
import { indexTtsWorker } from './index-tts-worker';

export const gestureModel = 'minimax-h3-local';
const steps = 40;
const interpolator = path.resolve('resources/page-join/page-join.exe');
const running = new Map<string, string>();
export function gestureProgress(id: string) {
  const file = running.get(id);
  if (!file) return;
  try {
    const raw = readFileSync(file, 'ascii');
    if (!/^\d+$/.test(raw)) return;
    const n = Math.min(steps, Number(raw));
    return {
      message:
        n === steps ? '正在解码视频、分离背景并进行光流插帧' : '正在生成动作 · 第 ' + (n + 1) + ' / ' + steps + ' 步',
      fraction: 0.15 + (0.7 * n) / steps,
    };
  } catch {
    return { message: '正在加载首尾帧模型并处理参考画面', fraction: 0.1 };
  }
}
const script = fileURLToPath(new URL('./minimax-motion.py', import.meta.url));

function config(env: NodeJS.ProcessEnv) {
  const root = env.MINIMAX_H3_DIR ?? '';
  const python = env.MINIMAX_H3_PYTHON || path.join(root, 'venv', 'Scripts', 'python.exe');
  const cache = path.join(root, 'ms_cache', 'models');
  const processor = path.join(cache, 'MiniMax--MiniMax-H3', 'snapshots', 'master', 'FL2VA', 'processor');
  const folder = path.join(cache, 'DiffSynth-Studio--MiniMax-H3-NF4', 'snapshots', 'master');
  const weights = [
    'minimax-h3-fl2va-nf4',
    'minimax-h3-text-encoder-nf4',
    'video_vae_nf4',
    'audio_vae_nf4',
  ].map((name) => path.join(folder, name + '.safetensors'));
  return { root, python, processor, weights, longEdge: 960, steps };
}

export function gestureIssue(env: NodeJS.ProcessEnv) {
  const { root, python, weights, processor } = config(env);
  if (env.S3_BUCKET || !path.isAbsolute(root) || !path.isAbsolute(python))
    return 'MiniMax H3 需要本机磁盘存储与 MINIMAX_H3_DIR 绝对路径。';
  const files = [
    python,
    script,
    interpolator,
    path.join(root, 'DiffSynth-Studio/diffsynth/pipelines/minimax_h3_audio_video.py'),
    ...weights,
    ...[
      'tokenizer.json',
      'tokenizer_config.json',
      'chat_template.json',
      'preprocessor_config.json',
      'video_preprocessor_config.json',
      'merges.txt',
      'vocab.json',
    ].map((f) => path.join(processor, f)),
  ];
  for (const file of files) {
    const info = statSync(file, { throwIfNoEntry: false });
    if (!info?.isFile() || !info.size)
      return 'MiniMax H3 缺少 ' + path.basename(file) + '，请检查 FL2VA 模型目录。';
  }
}

export function validateGesture(input: GenerationInput) {
  if (
    input.kind !== 'motion' ||
    input.model !== gestureModel ||
    input.durationMs !== 4000 ||
    !input.imageAssetId ||
    !input.endImageAssetId ||
    input.audioAssetId ||
    input.videoAssetId
  )
    throw new Error('MiniMax H3 只接受 4 秒无声动作和待机首尾帧。');
  if (!input.text?.trim() || input.text.length > 300) throw new Error('请用 1–300 字描述一个讲师动作。');
}

export async function encodeGesture(dir: string, ffmpeg: string, ffprobe?: string) {
  const { width, height, count, canvas } = JSON.parse(await readFile(path.join(dir, 'frames.json'), 'utf8'));
  const raw = path.join(dir, 'frames.rgba'),
    output = path.join(dir, 'motion.webm');
  if (
    count !== 90 ||
    ![width, height].every((x) => Number.isInteger(x) && x >= 32 && x <= 960 && x % 32 === 0) ||
    !Array.isArray(canvas) ||
    canvas.length !== 2 ||
    !canvas.every((x) => Number.isInteger(x) && x >= 64 && x <= 4096) ||
    (await stat(raw)).size !== count * width * height * 4
  )
    throw new Error('MiniMax H3 动作帧不完整。');
  if (canvas[0] === 960 && canvas[1] === 960 && (width !== 960 || height !== 960))
    throw new Error('需要原生 960 × 960 动作，已拒绝低分辨率放大。');
  // Reuse the desktop's bidirectional flow and premultiplied alpha for the
  // native 17n+5 sequence. Independently interpolating RGB and matte leaves halos.
  const size = canvas.map((x) => 2 * Math.ceil(x / 2));
  const spec = path.join(dir, 'retime.json');
  await writeFile(spec, JSON.stringify({
    kind: 'retime-gesture', ffmpeg, input: raw, output,
    width, height, count, canvas: size,
  }));
  await run(interpolator, [spec], { timeoutMs: 600000 });
  const info = await probe(output, ffprobe);
  const clock = await videoClock(ffprobe || 'ffprobe', output);
  if (
    info.width !== size[0] || info.height !== size[1] || info.hasAudio ||
    info.durationMs !== 4000 ||
    clock.frames !== 100 ||
    clock.drift > 1 ||
    !(await hasMatte(ffmpeg, output, 4000))
  )
    throw new Error('MiniMax H3 动作时长或透明通道异常，请检查待机背景。');
  return output;
}

export async function renderGesture(
  id: string,
  input: GenerationInput,
  dir: string,
  ffmpeg: string,
  env: NodeJS.ProcessEnv,
) {
  validateGesture(input);
  const settings = config(env);
  await writeFile(
    path.join(dir, 'motion.json'),
    JSON.stringify({
      ...settings,
      description: input.text!.trim(),
      seed: randomInt(1, 2147483647),
    }),
    { flag: 'wx' },
  );
  try {
    running.set(id, path.join(dir, 'step.txt'));
    await indexTtsWorker.withExclusiveGpu(() =>
      run(settings.python, ['-X', 'utf8', '-X', 'faulthandler', '-I', script], {
        cwd: dir,
        timeoutMs: 3 * 3600000,
      }),
    );
  } catch (e) {
    const detail = (e as Error).message;
    if (/3221225477|access violation/i.test(detail)) {
      const trace = await readFile(path.join(dir, 'native-trace.txt'), 'utf8').catch(() => '');
      const frame = (trace || detail).split(/\r?\n/).find((s) => s.includes('line ') && s.includes(' in '));
      throw new Error(
        'MiniMax H3 本机运行库访问冲突，未生成素材。请检查 PyTorch、CUDA 和显存配置。' +
          (frame?.split(/[\\/]/).at(-1)?.slice(-180) || ''),
      );
    }
    if (/CUDA out of memory|OutOfMemoryError/i.test(detail))
      throw new Error('MiniMax H3 显存不足，请等待其他 GPU 任务结束后重试。');
    const cause = detail
      .trim()
      .split(/\r?\n/)
      .reverse()
      .find((s) => /Error: /.test(s));
    throw new Error('MiniMax H3 动作生成失败，' + (cause || detail.slice(-320)));
  } finally {
    running.delete(id);
  }
  return encodeGesture(dir, ffmpeg, env.FFPROBE_PATH);
}
