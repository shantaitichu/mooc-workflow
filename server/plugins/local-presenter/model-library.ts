import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import type { LocalModelLibrary } from '../../../shared/types';

// One loader per compatible weight format. Individual checkpoints require no configuration.
const formats = [
  { model: 'index-tts2', extension: '.pth', format: 'IndexTTS 2 GPT 主权重' },
  { model: 'heygem-local', extension: '.pth', format: 'HeyGem DINet 主权重（anylang）' },
] as const;
type Entry = { id: string; name: string; file: string };
const stamp = (s: { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint }) =>
  [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');

export class ModelLibrary {
  readonly directory: string;
  private cached = new Map<string, { stamp: string; id: string }>();
  private scanning?: Promise<Map<string, Entry[]>>;
  constructor(directory: string) { this.directory = path.resolve(directory); }

  private async scan() {
    const next = new Map<string, { stamp: string; id: string }>();
    const groups = new Map<string, Entry[]>();
    for (const { model, extension } of formats) {
      const dir = path.join(this.directory, model);
      await mkdir(dir, { recursive: true });
      if (!(await lstat(dir)).isDirectory()) throw new Error('模型子目录必须是普通目录：' + model);
      const entries: Entry[] = [];
      const files = await readdir(dir, { withFileTypes: true });
      for (const f of files.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!f.isFile() || f.name.startsWith('.') || path.extname(f.name).toLowerCase() !== extension) continue;
        const file = path.join(dir, f.name);
        try {
          const info = await lstat(file, { bigint: true });
          if (!info.isFile() || !info.size) continue;
          const version = stamp(info);
          let item = this.cached.get(file);
          if (item?.stamp !== version) {
            const hash = createHash('sha256');
            for await (const chunk of createReadStream(file, { highWaterMark: 1024 * 1024 })) hash.update(chunk);
            if (stamp(await lstat(file, { bigint: true })) !== version) continue;
            item = { stamp: version, id: hash.digest('hex') };
          }
          next.set(file, item);
          if (!entries.some(e => e.id === item.id)) entries.push({ id: item.id, name: f.name, file });
        } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
      }
      groups.set(model, entries);
    }
    this.cached = next;
    return groups;
  }
  private entries() {
    return this.scanning ??= this.scan().finally(() => { this.scanning = undefined; });
  }
  async list(): Promise<LocalModelLibrary> {
    const groups = await this.entries();
    return { directory: this.directory, families: formats.map(({ model, format }) => ({
      model, format, folder: model, weights: groups.get(model)!.map(({ id, name }) => ({ id, name })),
    })) };
  }
  async resolve(model: string, id: string) {
    const entry = (await this.entries()).get(model)?.find(e => e.id === id);
    if (!entry) throw new Error('找不到已选模型权重。请恢复原文件，或在「模型与预算」中重新选择并保存。');
    return entry.file;
  }
}
