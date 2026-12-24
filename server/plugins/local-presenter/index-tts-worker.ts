import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const runner = fileURLToPath(new URL('./local-model.py', import.meta.url));

const marker = '@@MOOC_TTS@@';
interface Pending {
  id: string;
  finish(error?: Error): void;
}
interface Runtime {
  child: ChildProcessWithoutNullStreams;
  key: string;
  closed: Promise<void>;
  stopping: boolean;
  idle?: NodeJS.Timeout;
  pending?: Pending;
  stderr: string;
}
interface SynthesisRequest {
  voice: string;
  textFile: string;
  output: string;
}

export class IndexTtsWorker {
  private runtime?: Runtime;
  private tail: Promise<unknown> = Promise.resolve();
  private shuttingDown = false;
  constructor(private readonly idleMs = 180000, private readonly jobMs = 30 * 60000) {}

  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const next = this.tail.then(action);
    this.tail = next.catch(() => {});
    return next;
  }
  private start(python: string, root: string, script: string, key: string, weight?: string): Runtime {
    const child = spawn(python, ['-s', '-B', '-u', script, 'tts-worker', '--root', root, ...(weight ? ['--weight', weight] : [])], {
      windowsHide: true, shell: false, stdio: 'pipe',
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    });
    let closed!: () => void;
    const runtime: Runtime = { child, key, stopping: false, stderr: '', closed: new Promise(resolve => { closed = resolve; }) };
    this.runtime = runtime;
    const killOnExit = () => { child.kill('SIGKILL'); };
    process.once('exit', killOnExit);
    child.once('close', (code, signal) => {
      if (this.runtime === runtime) this.runtime = undefined;
      clearTimeout(runtime.idle);
      process.removeListener('exit', killOnExit);
      runtime.pending?.finish(new Error('IndexTTS 子进程已退出 (' + (signal ?? code) + ') ' + runtime.stderr.trim().slice(-500)));
      closed();
    });
    const failed = (e: Error) => {
      runtime.stopping = true;
      runtime.pending?.finish(new Error('IndexTTS 子进程通信失败：' + e.message));
      child.kill('SIGKILL');
    };
    child.once('error', failed);
    child.stdin.on('error', failed);
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { runtime.stderr = (runtime.stderr + chunk).slice(-4096); });
    let buffer = '';
    let oversized = false;
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      const lines = (buffer + chunk).split(/[\r\n]/);
      buffer = lines.pop()!;
      for (const line of lines) {
        if (!oversized && line.startsWith(marker) && runtime.pending) {
          if (line.length > 16384) { failed(new Error('IndexTTS 返回了过长的协议消息')); return; }
          try {
            const reply = JSON.parse(line.slice(marker.length));
            if (reply.id !== runtime.pending.id || typeof reply.ok !== 'boolean')
              throw new Error('IndexTTS 响应与当前请求不匹配');
            runtime.pending.finish(reply.ok ? undefined : new Error('IndexTTS 推理失败：' + String(reply.error ?? '未知错误').slice(0, 500)));
          } catch (e) { failed(e instanceof Error ? e : new Error('IndexTTS 响应格式错误')); return; }
        }
        oversized = false;
      }
      if (buffer.length > 16384) {
        if (!oversized && buffer.startsWith(marker)) { failed(new Error('IndexTTS 返回了过长的协议消息')); return; }
        oversized = true;
        buffer = '';
      }
    });
    return runtime;
  }
  private async close(runtime: Runtime, force = false) {
    clearTimeout(runtime.idle);
    runtime.stopping = true;
    if (force) runtime.child.kill('SIGKILL');
    else if (!runtime.child.stdin.destroyed) runtime.child.stdin.end();
    const killTimer = setTimeout(() => runtime.child.kill('SIGKILL'), 4000);
    let guard: NodeJS.Timeout | undefined;
    try {
      await Promise.race([runtime.closed, new Promise<never>((_, reject) => {
        guard = setTimeout(() => reject(new Error('IndexTTS 子进程尚未退出，无法切换模型')), 15000);
      })]);
    } finally { clearTimeout(killTimer); clearTimeout(guard); }
  }
  synthesize(python: string, root: string, request: SynthesisRequest, weight?: string, weightId?: string) {
    return this.serialize(async () => {
      const script = runner;
      const key = JSON.stringify([python, root, script, weightId]);
      if (this.runtime && (this.runtime.key !== key || this.runtime.stopping)) await this.close(this.runtime);
      if (this.shuttingDown) throw new Error('后台正在关闭');
      const runtime = this.runtime ?? this.start(python, root, script, key, weight);
      clearTimeout(runtime.idle);
      runtime.stderr = '';
      const id = randomUUID();
      try {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => pending.finish(new Error('IndexTTS 推理超时')), this.jobMs);
          const pending: Pending = { id, finish: (err) => {
            if (runtime.pending !== pending) return;
            runtime.pending = undefined;
            clearTimeout(timer);
            if (err) reject(err); else resolve();
          } };
          runtime.pending = pending;
          runtime.child.stdin.write(JSON.stringify({id, voice:path.resolve(request.voice), textFile:path.resolve(request.textFile),
            output:path.resolve(request.output)}) + '\n', 'utf8', err => { if (err) pending.finish(err); });
        });
      } catch (error) {
        await this.close(runtime, true);
        throw error;
      }
      runtime.idle = setTimeout(() => {
        void this.serialize(async () => {
          if (this.runtime === runtime && runtime.idle === idleTimer) await this.close(runtime);
        }).catch(() => {});
      }, this.idleMs);
      const idleTimer = runtime.idle;
      idleTimer.unref();
    });
  }
  withExclusiveGpu<T>(run: () => Promise<T>): Promise<T> {
    return this.serialize(async () => {
      if (this.runtime) await this.close(this.runtime);
      if (this.shuttingDown) throw new Error('后台正在关闭');
      return run();
    });
  }
  async shutdown() {
    this.shuttingDown = true;
    if (this.runtime) await this.close(this.runtime, true);
  }
}
export const indexTtsWorker = new IndexTtsWorker();
