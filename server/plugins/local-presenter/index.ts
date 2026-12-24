import path from 'node:path';
import { gestureIssue, gestureProgress, gestureModel, renderGesture, validateGesture } from './minimax-motion';
import { existsSync, statSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { frameMs, maxFrameDrift } from '../../../shared/media-time';
import { checkTrack } from '../../../desktop/media-check';
import { findTool } from '../../../desktop/process';
import { probe } from '../../../desktop/media';
import { run } from '../../../desktop/process';
import type { GenerationInput } from '../../../shared/types';
import type { ObjectStore } from '../../objects';
import type { ProviderResult } from '../../providers';
import { indexTtsWorker, runner } from './index-tts-worker';
import { ModelLibrary } from './model-library';
import type { ModelPlugin } from '../../model-backend';
import { maxPresenterVideoMs } from '../../../shared/domain';

export const indexTts = 'index-tts2';
export const heyGem = 'heygem-local';
const maxOutputBytes = 256 * 1024 ** 2;
const sampleRate = 24000;

// The task record keeps just the first 500 characters. Python puts the cause last.
export function heyGemError(error: Error) {
  const lines = error.message.trim().split(/\r?\n/);
  const cause = lines.reverse().find(line => /^[\w.]*Error: /.test(line));
  if (!cause) return error;
  if (/No CUDA GPUs are available|Found no NVIDIA driver|no CUDA-capable device|CUDA driver initialization failed/i.test(cause))
    return new Error('HeyGem 无法生成口型，服务器未检测到可用的 NVIDIA 显卡（CUDA）。请在服务器运行 nvidia-smi 检查显卡和驱动。恢复后点击「重试 / 继续本页」可复用已有配音。');
  if (/CUDA out of memory/i.test(cause))
    return new Error('HeyGem 生成口型时显存不足。请等其他显卡任务结束，再点击「重试 / 继续本页」。');
  return new Error('HeyGem 口型生成失败，' + cause);
}

export function localModelIssue(model: string, env: NodeJS.ProcessEnv): string | undefined {
  if (model === gestureModel) return gestureIssue(env);
  const prefix = model === indexTts ? 'INDEXTTS' : 'HEYGEM';
  if (env.S3_BUCKET) return '本地模型路线需要使用服务器磁盘存储素材。';
  const python = env[prefix + '_PYTHON'];
  const root = env[prefix + '_DIR'];
  const setup = '请配置服务器上的 ' + prefix + '_PYTHON 与 ' + prefix + '_DIR。';
  if (!python || !root || !path.isAbsolute(python) || !path.isAbsolute(root)) return setup;
  try {
    if (!statSync(python).isFile() || !statSync(root).isDirectory()) return setup;
  } catch {
    return setup;
  }
  if (!existsSync(runner)) return '服务器缺少本地模型运行脚本。';
}

type SpeechPart = string | number;
type XmlNode = { '#text'?: string; speak?: XmlNode[]; sub?: XmlNode[]; break?: XmlNode[]; ':@'?: Record<string, string> };

// IndexTTS consumes plain text. Keep each requested pause in milliseconds and pronounce dictionary aliases.
export function localSpeechParts(input: Pick<GenerationInput, 'text' | 'ssml'>): SpeechPart[] {
  if (!input.ssml) {
    if (!input.text?.trim()) throw new Error('配音文本不能为空');
    return [input.text];
  }
  if (XMLValidator.validate(input.ssml) !== true || /<!|<\?/i.test(input.ssml))
    throw new Error('本地配音 SSML 格式错误');
  const parser = new XMLParser({ preserveOrder: true, ignoreAttributes: false, trimValues: false, parseTagValue: false });
  const nodes = parser.parse(input.ssml) as XmlNode[];
  if (nodes.length !== 1 || !nodes[0].speak) throw new Error('本地配音需要 speak 根元素');
  const parts: SpeechPart[] = [];
  let sentence = '';
  let totalPause = 0;
  for (const node of nodes[0].speak) {
    if (node['#text'] !== undefined) sentence += node['#text'];
    else if (node.sub && typeof node[':@']?.['@_alias'] === 'string') sentence += node[':@']['@_alias'];
    else if (node.break) {
      const match = /^(\d{1,5})ms$/.exec(node[':@']?.['@_time'] ?? '');
      if (!match || Number(match[1]) > 10000) throw new Error('本地配音单次停顿上限为 10000ms');
      if (sentence.trim()) parts.push(sentence.trim());
      sentence = '';
      const pause = Number(match[1]);
      totalPause += pause;
      if (pause) {
        const prev = parts.at(-1);
        if (typeof prev === 'number') parts[parts.length - 1] = prev + pause;
        else parts.push(pause);
      }
    } else throw new Error('本地配音仅支持文本、读音替换与停顿');
  }
  if (sentence.trim()) parts.push(sentence.trim());
  if (!parts.some(p => typeof p === 'string')) throw new Error('配音文本不能为空');
  if (totalPause > 300000 || parts.filter(p => typeof p === 'string').join('').length > 5000)
    throw new Error('配音过长，请分段提交。');
  return parts;
}

export class LocalModels {
  constructor(readonly objects: ObjectStore, readonly env: NodeJS.ProcessEnv) {}

  private voicePath(id: string) {
    if (!/^index-tts2-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id))
      throw new Error('本地音色标识无效');
    return path.join(this.objects.directory, 'index-tts-voices', id + '.wav');
  }
  async deleteVoice(id: string) {
    await rm(this.voicePath(id), { force: true });
  }
  private ffmpeg() {
    if (this.env.FFMPEG_PATH) return this.env.FFMPEG_PATH;
    if (this.env.FFPROBE_PATH) {
      const sibling = path.join(path.dirname(this.env.FFPROBE_PATH), process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
      if (existsSync(sibling)) return sibling;
    }
    return 'ffmpeg';
  }
  private async media(file: string, expected: 'audio' | 'video') {
    const size = (await stat(file)).size;
    if (!size || size > maxOutputBytes) throw new Error('本地模型产物为空或超过 256 MiB');
    const info = await probe(file, this.env.FFPROBE_PATH);
    if (!info.durationMs || (expected === 'audio' ? !info.hasAudio : !info.width || !info.height))
      throw new Error('本地模型未生成有效的音视频轨道');
    return info;
  }
  private async writeInput(user: string, id: string | undefined, target: string) {
    if (!id) throw new Error('本地模型缺少输入素材');
    await this.objects.owned(user, id);
    await writeFile(target, await this.objects.read(id), { mode: 0o600, flag: 'wx' });
  }
  private async synthesize(input: GenerationInput, userId: string, dir: string, weight?: string): Promise<ProviderResult> {
    let reference: string;
    if (input.audioAssetId) {
      reference = path.join(dir, 'reference.wav');
      await this.writeInput(userId, input.audioAssetId, reference);
    } else {
      const [row] = await this.objects.db.query('SELECT provider_id FROM voices WHERE id=$1 AND user_id=$2 AND model=$3',
        [input.voiceId ?? '', userId, indexTts]);
      if (!row) throw new Error('请导入讲师参考录音，或选择当前账号已有的本地音色');
      reference = this.voicePath(row.provider_id);
    }
    const output = path.join(dir, 'speech.wav');
    const pcm = path.join(dir, 'speech.pcm');
    const fragment = path.join(dir, 'fragment.wav');
    const raw = path.join(dir, 'fragment.pcm');
    const textFile = path.join(dir, 'text.txt');
    const speed = input.speed ?? 1;
    if (!Number.isFinite(speed) || speed < 0.5 || speed > 2) throw new Error('语速必须在 0.5–2 倍之间');
    let totalBytes = 0;
    for (const part of localSpeechParts(input)) {
      let chunk: Buffer;
      if (typeof part === 'number') chunk = Buffer.alloc(Math.round(part * sampleRate / 1000) * 2);
      else {
        await writeFile(textFile, part, { mode: 0o600 });
        await rm(fragment, { force: true });
        await indexTtsWorker.synthesize(this.env.INDEXTTS_PYTHON!, this.env.INDEXTTS_DIR!,
          { voice: reference, textFile, output: fragment }, weight, input.weightId);
        await this.media(fragment, 'audio');
        await run(this.ffmpeg(), ['-nostdin', '-y', '-v', 'error', '-i', fragment, '-map', '0:a:0', '-af', 'atempo=' + speed,
          '-ar', String(sampleRate), '-ac', '1', '-f', 's16le', raw]);
        if ((await stat(raw)).size > maxOutputBytes) throw new Error('本地配音超过 256 MiB');
        chunk = await readFile(raw);
      }
      totalBytes += chunk.length;
      if (totalBytes > maxOutputBytes - 4096) throw new Error('本地配音超过 256 MiB');
      await appendFile(pcm, chunk, { mode: 0o600 });
    }
    await run(this.ffmpeg(), ['-nostdin', '-y', '-v', 'error', '-f', 's16le', '-ar', String(sampleRate), '-ac', '1',
      '-i', pcm, '-c:a', 'pcm_s16le', output]);
    await this.media(output, 'audio');
    return { bytes: await readFile(output), mime: 'audio/wav' };
  }

  async submit(input: GenerationInput, userId: string, requestId: string, weight?: string): Promise<ProviderResult> {
    const issue = localModelIssue(input.model, this.env);
    if (issue) throw new Error(issue);
    const dir = await mkdtemp(path.join(this.objects.directory, 'local-job-'));
    try {
      if (input.model === indexTts && input.kind === 'clone') {
        const id = indexTts + '-' + requestId;
        const voice = this.voicePath(id);
        const source = path.join(dir, 'reference');
        await this.writeInput(userId, input.audioAssetId, source);
        const normalized = path.join(dir, 'reference.wav');
        await run(this.ffmpeg(), ['-nostdin', '-v', 'error', '-i', source, '-map', '0:a:0', '-ac', '1', '-ar',
          String(sampleRate), '-c:a', 'pcm_s16le', normalized]);
        await mkdir(path.dirname(voice), { recursive: true, mode: 0o700 });
        await rename(normalized, voice);
        return { voiceId: id };
      }
      if (input.model === indexTts && input.kind === 'speech') return await this.synthesize(input, userId, dir, weight);
      if (input.model === gestureModel) {
        validateGesture(input);
        await this.writeInput(userId, input.imageAssetId, path.join(dir,'first.png'));
        await this.writeInput(userId, input.endImageAssetId, path.join(dir,'last.png'));
        const output = await renderGesture(requestId,input,dir,this.ffmpeg(),this.env);
        await this.media(output,'video');
        return { bytes: await readFile(output), mime:'video/webm' };
      }
      if (input.model !== heyGem || input.kind !== 'lipsync') throw new Error('本地模型与任务类型不匹配');
      const video = path.join(dir, 'presenter.mp4');
      const audio = path.join(dir, 'speech.wav');
      const output = path.join(dir, 'result.mp4');
      await this.writeInput(userId, input.videoAssetId, video);
      await this.writeInput(userId, input.audioAssetId, audio);
      const probeTool = await findTool('ffprobe', this.env.FFPROBE_PATH);
      if (!probeTool || !input.durationMs) throw new Error('请检查 FFprobe 和本页配音时长。');
      // Validate before loading any GPU models, including queued jobs from an older client.
      await checkTrack(this.ffmpeg(),probeTool,video,input.durationMs,false,'HeyGem 驱动视频',new AbortController().signal);
      try {
        await indexTtsWorker.withExclusiveGpu(() => run(this.env.HEYGEM_PYTHON!, [
          runner, 'heygem', '--root', this.env.HEYGEM_DIR!, '--video', video,
          '--audio', audio, '--output', output, ...(weight ? ['--weight', weight] : [])], { timeoutMs: 2 * 3600000 }));
      } catch (error) {
        throw error instanceof Error ? heyGemError(error) : error;
      }
      const info = await this.media(output, 'video');
      if (input.videoFrame && (info.width !== input.videoFrame.width || info.height !== input.videoFrame.height))
        throw new Error('HeyGem 产物尺寸与输入人物视频不一致');
      if (Math.abs(info.durationMs! - input.durationMs) > frameMs * maxFrameDrift)
        throw new Error('HeyGem 输出与配音相差超过两帧，请检查口型模型输出。');
      return { bytes: await readFile(output), mime: 'video/mp4' };
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
    }
  }
}

export function createPlugin(objects: ObjectStore, env: NodeJS.ProcessEnv): ModelPlugin {
  const local = new LocalModels(objects, env);
  const library = new ModelLibrary(env.MOOC_MODELS_DIR || '.data/models');
  const enabled = new Set((env.ENABLED_VERIFIED_MODELS ?? '').split(',').map(id => id.trim()));
  const models = [
    { id: indexTts, name: 'IndexTTS 2（服务器本地）', kind: 'speech' as const, unit: '万字符', acceptsSpeechReference: true },
    { id: heyGem, name: 'HeyGem（服务器本地）', kind: 'lipsync' as const, unit: '分钟', maxDurationMs: maxPresenterVideoMs },
    ...(env.MINIMAX_H3_DIR || enabled.has(gestureModel)
      ? [{ id: gestureModel, name: 'MiniMax H3 · 首尾帧（服务器本地）', kind:'motion' as const, unit:'段', maxDurationMs:4000 }] : []),
  ].map(model => {
    const reason = localModelIssue(model.id, env) ?? (enabled.has(model.id) ? undefined : '服务器尚未启用此模型');
    return { ...model, available: !reason, reason, priceMicros: 0 };
  });
  return {
    models,
    retryInterrupted: true,
    progress: gestureProgress,
    library: () => library.list(),
    async validate(input) {
      if (input.model===gestureModel) validateGesture(input);
      if (input.kind === 'speech') localSpeechParts(input);
      if (input.weightId) {
        if (input.kind !== 'speech' && input.kind !== 'lipsync') throw new Error('此任务不使用可替换权重');
        await library.resolve(input.model, input.weightId);
      }
    },
    async submit(input, userId, requestId) {
      const file = input.weightId ? await library.resolve(input.model, input.weightId) : undefined;
      return local.submit(input, userId, requestId, file);
    },
    async poll() { throw new Error('本地模型任务没有上游任务 ID'); },
    deleteVoice: local.deleteVoice.bind(local),
    shutdown: () => indexTtsWorker.shutdown(),
  };
}
