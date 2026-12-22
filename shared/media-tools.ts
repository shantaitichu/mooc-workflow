// Workstation only. Keep a matched, verified pair outside both Git and the rolling app releases.
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

export function fileDigest(file: string) {
  const fd = openSync(file, 'r');
  try {
    const block = Buffer.allocUnsafe(1024 * 1024);
    const hash = createHash('sha256');
    let size;
    while ((size = readSync(fd, block, 0, block.length, null))) hash.update(block.subarray(0, size));
    return hash.digest('hex');
  } finally {
    closeSync(fd);
  }
}
const tools = ['ffmpeg', 'ffprobe'] as const;
const manifest = (root: string) => path.join(root, '.data', 'workstation', 'media-tools.json');
function version(name: string, file: string) {
  const header = execFileSync(file, ['-version'], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 10000,
  }).split(/\s+/);
  if (header[0] !== name || header[1] !== 'version' || !header[2]) throw new Error('无效的媒体工具 ' + name);
  return header[2];
}
function inspect(root: string, lock: Record<string, string>) {
  const files: string[] = [];
  for (const tool of tools) {
    if (!/^[a-f0-9]{64}$/.test(lock[tool])) throw new Error('媒体工具版本记录损坏。');
    const file = path.join(path.dirname(manifest(root)), 'media', lock[tool], tool + '.exe');
    if (!existsSync(file) || fileDigest(file) !== lock[tool])
      throw new Error(
        tool + ' 校验失败。请检查服务器 .env 路径并运行 node scripts/workstation.mjs pin-media。',
      );
    if (version(tool, file) !== lock.version) throw new Error('FFmpeg 和 FFprobe 版本不匹配。');
    files.push(file);
  }
  return { FFMPEG_PATH: files[0], FFPROBE_PATH: files[1], MOOC_MEDIA_VERSION: lock.version };
}
export function pinnedTools(root: string) {
  const file = manifest(root);
  if (existsSync(file)) return inspect(root, JSON.parse(readFileSync(file, 'utf8')));
}
export function pinTools(root: string, config: NodeJS.ProcessEnv) {
  const lock: Record<string, string> = {};
  for (const name of tools) {
    const source = config[name.toUpperCase() + '_PATH'];
    if (!source || !path.isAbsolute(source)) throw new Error('请为服务器配置 FFmpeg 和 FFprobe 的绝对路径。');
    const digest = (lock[name] = fileDigest(source));
    const folder = path.join(path.dirname(manifest(root)), 'media', digest);
    mkdirSync(folder, { recursive: true });
    const dest = path.join(folder, name + '.exe');
    if (!existsSync(dest) || fileDigest(dest) !== digest) {
      const stage = dest + '.' + randomUUID() + '.tmp';
      copyFileSync(source, stage);
      if (fileDigest(stage) !== digest) throw new Error('复制期间媒体工具发生变更。');
      renameSync(stage, dest);
    }
    if (name === 'ffmpeg') lock.version = version(name, dest);
  }
  const env = inspect(root, lock);
  const pending = manifest(root) + '.' + randomUUID() + '.tmp';
  writeFileSync(pending, JSON.stringify(lock, null, 2));
  renameSync(pending, manifest(root));
  return env;
}
