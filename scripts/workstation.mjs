import { workstationBusy } from '../shared/workstation-busy.ts';
import { pinTools, pinnedTools } from '../shared/media-tools.ts';
import { createHash } from 'node:crypto';
import { execFileSync, fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { ensureJoinHelper } from './build-page-join.cjs';

const script = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(script), '..');
process.chdir(root);
process.env.PATH = path.dirname(process.execPath) + path.delimiter + process.env.PATH;
const builds = path.join(root, '.data', 'workstation');
mkdirSync(builds, { recursive: true });
const manifest = path.join(builds, 'active.json');
const readActive = () => existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')) : undefined;
const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim();
const run = (cwd, args) => execFileSync(process.execPath, args, { cwd, stdio: 'inherit', windowsHide: true });

function mediaTools() {
  const existing = pinnedTools(root);
  if (existing) return existing;
  if (process.platform !== 'win32' || !existsSync('.env')) return;
  const config = parseEnv(readFileSync('.env', 'utf8'));
  if (config.FFMPEG_PATH && config.FFPROBE_PATH) return pinTools(root, config);
}

function build() {
  const tools = mediaTools();
  const revision = head();
  if (readActive()?.revision === revision) return tools;
  const config = existsSync('.env') ? parseEnv(readFileSync('.env','utf8')) : {};
  const defer = () => {
    if (!readActive() || !workstationBusy(root,{ ...config, ...process.env })) return false;
    console.log('检测到正在制作的任务。已保留原工作台，任务结束后重新打开工作台即可应用更新。');
    return true;
  };
  if (defer()) return tools;
  const delayed = new Error('workstation busy');
  const lock = path.join(builds, 'building.pid');
  try {
    writeFileSync(lock, String(process.pid), { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const pid = Number(readFileSync(lock, 'utf8'));
    try { process.kill(pid, 0); }
    catch (e) {
      if (e.code !== 'ESRCH') throw e;
      rmSync(lock);
      return build();
    }
    throw new Error('另一进程正在构建服务器版本。完成后可重新打开客户端。');
  }
  try {
    const prior = readActive();
    const lockHash = createHash('sha256').update(readFileSync('package-lock.json')).digest('hex');
    // Each running desktop and API keeps its assets until the next release is ready.
    const release = mkdtempSync(path.join(builds, revision.slice(0, 12) + '-'));
    const modules = path.join(release, 'node_modules');
    let linked = false;
    try {
      const index = path.join(release, 'snapshot.index');
      const snapshot = { env: { ...process.env, GIT_INDEX_FILE: index }, windowsHide: true };
      execFileSync('git', ['read-tree', revision], snapshot);
      execFileSync('git', ['checkout-index', '--all', '--prefix=' + release.replaceAll('\\', '/') + '/'], snapshot);
      unlinkSync(index);
      const previousModules = prior && path.join(builds, prior.folder, 'node_modules');
      const installed = previousModules && existsSync(previousModules) ? previousModules : path.resolve('node_modules');
      if ((!prior || prior.lockHash === lockHash) && existsSync(path.join(installed, 'electron/dist/electron.exe'))) {
        symlinkSync(realpathSync(installed), modules, 'junction');
        linked = true;
      } else {
        // Install a changed lockfile away from binaries still in use by open clients.
        execFileSync('cmd.exe', ['/d', '/c', 'npm ci && npx --no-install install-electron --no'],
          { cwd: release, stdio: 'inherit', windowsHide: true });
      }
      run(release, ['node_modules/typescript/bin/tsc', '--noEmit']);
      run(release, ['node_modules/vite/bin/vite.js', 'build']);
      run(release, ['scripts/build.mjs']);
      run(release, ['scripts/build-server.mjs']);
      ensureJoinHelper(root);
      if (head() !== revision) throw new Error('构建期间 Git 版本发生变化，请重试。');
      if (defer()) throw delayed;
      writeFileSync(manifest + '.new', JSON.stringify({ revision, lockHash, folder: path.basename(release) }));
      renameSync(manifest + '.new', manifest);
    } catch (error) {
      if (linked) unlinkSync(modules);
      rmSync(release, { recursive: true, force: true });
      if (error === delayed) return tools;
      throw error;
    }
    console.log('已构建服务器版本 ' + revision.slice(0, 12));
  } finally { rmSync(lock, { force: true }); }
  return tools;
}

async function serve() {
  for (;;) {
    const active = readActive();
    if (!active) throw new Error('请先构建服务器版本');
    const child = fork(path.join(builds, active.folder, 'dist-server', 'index.mjs'), [], {
      env: { ...process.env, MOOC_WORKSTATION_REVISION: active.revision },
      windowsHide: true, stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    let reload = false;
    const timer = setInterval(() => {
      if (!reload && child.connected && readActive()?.revision !== active.revision) {
        reload = true;
        child.send('reload-workstation', () => {});
      }
    }, 1500);
    try {
      const [code] = await once(child, 'exit');
      if (!reload || code !== 0) { process.exitCode = code ?? 1; return; }
    } finally { clearInterval(timer); }
  }
}

async function open() {
  const tools = build();
  const active = readActive();
  const config = parseEnv(readFileSync('.env', 'utf8'));
  const url = 'http://127.0.0.1:' + Number(process.env.PORT ?? config.PORT ?? 8787) + '/health';
  const health = async () => {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000), redirect: 'error' });
      const info = await res.json();
      if (!res.ok || info.service !== 'mooc-studio') throw new Error('后台端口已有其他服务');
      return info;
    } catch (e) { if (e.cause?.code === 'ECONNREFUSED') return; throw e; }
  };
  if (!await health()) {
    const log = openSync(path.join(builds, 'backend.log'), 'a');
    try {
      const supervisor = spawn(process.execPath, [script, 'serve'], {
        detached: true, windowsHide: true, stdio: ['ignore', log, log],
      });
      await once(supervisor, 'spawn');
      supervisor.unref();
    } finally { closeSync(log); }
  }
  let info;
  for (let i = 0; i < 30; i++) {
    info = await health();
    if (info?.commit === active.revision) break;
    await delay(1000);
  }
  if (info?.commit !== active.revision) throw new Error('新版后台尚未就绪，可能正在等待上一版本的任务完成。日志见 .data/workstation/backend.log');
  const env = { ...process.env };
  for (const key of Object.keys(config)) delete env[key];
  for (const key of ['FFMPEG_PATH', 'FFPROBE_PATH', 'SOFFICE_PATH']) if (config[key]) env[key] = config[key];
  if (tools) Object.assign(env,tools);
  env.MOOC_DATA_DIR = process.env.MOOC_DATA_DIR || config.MOOC_DATA_DIR || path.resolve('.data/desktop');
  mkdirSync(env.MOOC_DATA_DIR, { recursive: true });
  const release = path.join(builds, active.folder);
  if (config.HEYGEM_PYTHON) {
    env.MOOC_FACE_PYTHON = config.HEYGEM_PYTHON;
    env.MOOC_FACE_SCRIPT = path.join(release, 'scripts', 'face-track.py');
  }
  const app = spawn(path.join(release, 'node_modules/electron/dist/electron.exe'), [release], {
    env, detached: true, stdio: 'ignore',
  });
  await once(app, 'spawn');
  app.unref();
}

switch (process.argv[2]) {
  case 'pin-media': console.log('已固定媒体工具 ' + pinTools(root, parseEnv(readFileSync('.env','utf8'))).MOOC_MEDIA_VERSION); break;
  case 'build': build(); break;
  case 'serve': await serve(); break;
  case 'open': await open(); break;
  default: throw new Error('使用 build、serve 或 open');
}
