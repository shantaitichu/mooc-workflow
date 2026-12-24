import { courseTarget, motionsChanged, profileMedia, syncMotions, type MotionTarget, type SpeakerRecord } from './speaker-motions';
import { mergeCourse, withProgress } from '../shared/course-draft';
import { fileDigest } from '../shared/media-tools';
import { pageSize, recordTask } from '../shared/task-time';
import { DatabaseSync } from 'node:sqlite';
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
  existsSync,
  statSync,
  renameSync,
  rmSync,
} from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import { newCourse, fingerprint, withLocalPresenter } from '../shared/domain';
import type { LayoutChange, LayoutPreset } from '../shared/types';
import { importLayouts, updateLayoutLibrary } from '../shared/layout';
import type { Course, Asset, AssetKind, DesktopSettings, LocalModelStatus, LocalTask, MediaInfo } from '../shared/types';

// Discard retired profile-form data when reading older projects. Historical files stay on disk.
function readCourse(json: string): Course {
  const course = JSON.parse(json);
  delete course.uploadConsent;
  if (course.speaker)
    for (const key of ['authorization', 'authorized', 'authorizationAssetId']) delete course.speaker[key];
  if (Array.isArray(course.assets))
    course.assets = course.assets.filter((a: Asset) => String(a.kind) !== 'authorization');
  return course;
}
export function inside(root: string, relative: string): string {
  const target = path.resolve(root, relative);
  const rel = path.relative(path.resolve(root), target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('无效的工程文件路径');
  return target;
}
export class WorkspaceStore {
  readonly db: DatabaseSync;
  localModels: LocalModelStatus[] = [];

  forConnectedModels(course: Course): Course {
    return this.localModels?.length ? withLocalPresenter(course) : course;
  }
  constructor(readonly root: string) {
    mkdirSync(root, { recursive: true });
    this.db = new DatabaseSync(path.join(root, 'workspace.sqlite'));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS courses(id TEXT PRIMARY KEY, data TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS versions(id INTEGER PRIMARY KEY, course_id TEXT NOT NULL, revision INTEGER NOT NULL, data TEXT NOT NULL, UNIQUE(course_id,revision));
      CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS remote_jobs(key TEXT PRIMARY KEY,job_id TEXT NOT NULL,input_hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS speaker_links(course_id TEXT NOT NULL,speaker_id TEXT NOT NULL,owner TEXT NOT NULL,PRIMARY KEY(course_id,speaker_id));
      CREATE TABLE IF NOT EXISTS speakers(id TEXT NOT NULL,owner TEXT NOT NULL,name TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(id,owner));
    `);
    this.seedSpeakerMotions();
    // Seed once. A deleted shared preset can still be present in an old course snapshot.
    if (this.secret('layout-library') === undefined) {
      this.db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES('layout-library',?)")
        .run(JSON.stringify(importLayouts(this.list())));
    }
    for (const task of this.runningTasks())
      this.setTask(
        {
          ...task,
          status: 'failed',
          message: '上次运行已中断。重新生成时会复用已完成素材，并恢复查询已提交的云任务。',
        },
        true,
      );
  }
  list(): Course[] {
    return (this.db.prepare('SELECT data FROM courses WHERE archived=0').all() as { data: string }[])
      .map((r) => this.forConnectedModels(readCourse(r.data)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  get(id: string): Course {
    const row = this.db.prepare('SELECT data FROM courses WHERE id=? AND archived=0').get(id) as
      { data: string } | undefined;
    if (!row) throw new Error('课程不存在');
    return this.forConnectedModels(readCourse(row.data));
  }
  create(title: string): Course {
    const course = this.forConnectedModels(newCourse(title));
    mkdirSync(this.courseRoot(course.id), { recursive: true });
    this.db.prepare('INSERT INTO courses(id,data) VALUES(?,?)').run(course.id, JSON.stringify(course));
    return course;
  }
  layoutLibrary(): LayoutPreset[] {
    return JSON.parse(this.secret('layout-library') ?? '[]');
  }
  private writeVersion(before: Course, after: Course) {
    this.db.prepare('INSERT OR IGNORE INTO versions(course_id,revision,data) VALUES(?,?,?)')
      .run(before.id, before.revision, JSON.stringify({ ...before, batches: undefined }));
    this.db.prepare('UPDATE courses SET data=? WHERE id=?').run(JSON.stringify(after), after.id);
  }

  // Links belong to the workspace, not to portable course documents or renderer input.
  private speakerOwner(course: Course): string {
    const row = this.db.prepare('SELECT owner FROM speaker_links WHERE course_id=? AND speaker_id=?')
      .get(course.id, course.speaker.id) as { owner: string } | undefined;
    return row?.owner ?? '';
  }

  private linkSpeaker(course: Course, owner: string) {
    this.db.prepare('INSERT OR REPLACE INTO speaker_links(course_id,speaker_id,owner) VALUES(?,?,?)')
      .run(course.id, course.speaker.id, owner);
  }

  private speakerRecord(speakerId: string, owner: string): SpeakerRecord | undefined {
    const row = this.db.prepare('SELECT data FROM speakers WHERE id=? AND owner=?').get(speakerId, owner) as
      { data: string } | undefined;
    return row && JSON.parse(row.data);
  }

  private speakerFolder(speakerId: string, owner: string) {
    if (!/^[a-f0-9-]{36}$/.test(speakerId)) throw new Error('讲师标识无效');
    return inside(this.root, 'speakers/' + fingerprint(owner) + '/' + speakerId);
  }

  private syncSpeaker(speakerId: string, owner: string, incoming?: Course, before?: Course, initial = false) {
    const library = owner ? this.speakerRecord(speakerId, owner) : undefined;
    const records = this.db.prepare(
      "SELECT c.id, c.data FROM courses c LEFT JOIN speaker_links l ON l.course_id=c.id AND l.speaker_id=? " +
      "WHERE c.archived=0 AND c.id<>? AND json_extract(c.data,'$.speaker.id')=? " +
      "AND coalesce(l.owner,'')=? ORDER BY json_extract(c.data,'$.updatedAt') DESC, c.id",
    ).all(speakerId, incoming?.id ?? '', speakerId, owner) as { id: string; data: string }[];
    if (!library && !records.length) return;
    const targets: MotionTarget[] = records.map(({ data }) => {
      const course = readCourse(data);
      return courseTarget(course, this.courseRoot(course.id));
    });
    if (library) {
      const target = { ...library, folder: this.speakerFolder(speakerId, owner) };
      if (initial) targets.push(target);
      else targets.unshift(target);
    }
    if (incoming) targets.push(courseTarget(incoming, this.courseRoot(incoming.id)));
    const modified = syncMotions(targets, before && incoming ? { before, after: incoming } : undefined);
    for (const { course, profile, assets } of modified) {
      if (!course) {
        this.db.prepare('UPDATE speakers SET data=? WHERE id=? AND owner=?')
          .run(JSON.stringify({ profile, assets: profileMedia(profile, assets) }), speakerId, owner);
      } else if (course !== incoming) {
        // Preserve the user's course order. Only an actual library change advances the revision.
        const prev = readCourse(records.find(r => r.id === course.id)!.data);
        course.revision++;
        this.writeVersion(prev, course);
      }
    }
  }

  private seedSpeakerMotions() {
    if (this.secret('speaker-motions-v1')) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const courses = this.db.prepare("SELECT id, json_extract(data,'$.speaker.id') AS speaker FROM courses WHERE archived=0")
        .all() as { id: string; speaker: string }[];
      for (const speaker of new Set(courses.map(c => c.speaker))) {
        const owners = this.speakersForId(speaker);
        // Older desktops also cached the same profile under 'local' before login.
        // Never merge multiple named accounts just because their profiles have the same ID.
        const accounts = owners.filter(o => o !== 'local');
        const owner = accounts.length === 1 ? accounts[0] : owners.length === 1 ? owners[0] : '';
        if (owner) {
          for (const c of courses.filter(c => c.speaker === speaker)) {
            this.db.prepare('INSERT OR IGNORE INTO speaker_links(course_id,speaker_id,owner) VALUES(?,?,?)')
              .run(c.id, speaker, owner);
          }
        }
        this.syncSpeaker(speaker, owner, undefined, undefined, true);
      }
      this.setSecret('speaker-motions-v1', '1');
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      // A missing legacy clip must not keep the workbench from opening. Retry next launch.
      console.warn('旧版讲师动作同步未完成', error);
    }
  }

  private speakersForId(speakerId: string) {
    const rows = this.db.prepare('SELECT owner FROM speakers WHERE id=?').all(speakerId) as { owner: string }[];
    return rows.map(row => row.owner);
  }

  save(incoming: Course, trusted = false, layoutChange?: LayoutChange, binding?: 'restore' | { owner: string }): Course {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.get(incoming.id);
      let course = this.forConnectedModels(structuredClone(incoming));
      if (course.revision !== current.revision) {
        if (trusted) throw new Error('课程已更新，本次后台写入已取消。');
        const row = this.db.prepare('SELECT data FROM versions WHERE course_id=? AND revision=?')
          .get(course.id, course.revision) as { data: string } | undefined;
        course = mergeCourse(row && this.forConnectedModels(readCourse(row.data)), course, current);
      } else if (!trusted) {
        course = withProgress(course, current);
      }
      course.revision = current.revision + 1;
      course.updatedAt = new Date().toISOString();
      if (layoutChange) {
        const library = updateLayoutLibrary(this.layoutLibrary(), course, layoutChange);
        this.setSecret('layout-library', JSON.stringify(library));
      }
      if (binding && binding !== 'restore') this.linkSpeaker(course, binding.owner);
      if (binding || motionsChanged(current, course))
        this.syncSpeaker(course.speaker.id, this.speakerOwner(course), course, binding ? undefined : current);
      this.writeVersion(current, course);
      this.db.exec('COMMIT');
      return course;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  saveDraftCopy(draft: Course): Course {
    const current = this.get(draft.id);
    const copy = this.forConnectedModels(withProgress(draft, current));
    copy.id = randomUUID();
    copy.title = draft.title.slice(0, 190) + '（编辑副本）';
    copy.revision = 0;
    copy.createdAt = copy.updatedAt = new Date().toISOString();
    const source = this.courseRoot(current.id);
    const root = this.courseRoot(copy.id);
    mkdirSync(root);
    try {
      // Only use paths from the stored course. The renderer cannot choose files to copy.
      for (const relative of [...current.assets.map(a => a.relativePath), ...this.renderFiles(current)]) {
        const target = inside(root, relative);
        mkdirSync(path.dirname(target), { recursive: true });
        copyFileSync(inside(source, relative), target);
      }
      this.db.prepare('INSERT INTO courses(id,data) VALUES(?,?)').run(copy.id, JSON.stringify(copy));
      const owner = this.speakerOwner(current);
      if (owner && current.speaker.id === copy.speaker.id) this.linkSpeaker(copy, owner);
      return copy;
    } catch (error) {
      rmSync(root, { recursive: true, force: true });
      throw error;
    }
  }
  mutate(id: string, change: (course: Course) => void): Course {
    const c = this.get(id);
    change(c);
    return this.save(c, true);
  }
  history(id: string) {
    this.get(id);
    return this.db.prepare(`SELECT revision, json_extract(data,'$.updatedAt') AS updatedAt,
      json_array_length(data,'$.slides') AS slideCount FROM versions
      WHERE course_id=? ORDER BY revision DESC`).all(id);
  }
  restoreVersion(id: string, revision: number): Course {
    const current = this.get(id);
    const row = this.db.prepare('SELECT data FROM versions WHERE course_id=? AND revision=?')
      .get(id, revision) as { data: string } | undefined;
    const old = row && readCourse(row.data);
    if (!old) throw new Error('历史版本不存在');
    return this.save(
      { ...old, batches: current.batches, revision: current.revision, assets: current.assets, artifacts: current.artifacts },
      true, undefined, 'restore',
    );
  }
  archive(id: string) {
    this.get(id);
    this.db.prepare('UPDATE courses SET archived=1 WHERE id=?').run(id);
  }
  speakers(owner: string): Array<{ id: string; name: string }> {
    return this.db.prepare('SELECT id,name FROM speakers WHERE owner=? ORDER BY name').all(owner) as Array<{
      id: string;
      name: string;
    }>;
  }
  saveSpeaker(courseId: string, owner: string) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const course = this.get(courseId);
      const profile = structuredClone(course.speaker);
      // Keep reviewed actions in the shared profile, including other idle variants.
      // Pending samples are private to the course where they were generated.
      profile.motions = profile.motions.filter(m => m.reviewed);
      const assets = profileMedia(profile, course.assets);
      const dir = this.speakerFolder(profile.id, owner);
      mkdirSync(dir, { recursive: true });
      for (const a of assets) {
        const dest = path.join(dir, path.basename(a.relativePath));
        if (!existsSync(dest) || fileDigest(dest) !== a.sha256)
          copyFileSync(inside(this.courseRoot(courseId), a.relativePath), dest);
      }
      const saved = this.speakerRecord(profile.id, owner);
      if (saved) {
        // Keep idle variants that were not loaded into the course being saved.
        const known = new Set(profile.motions.map(m => m.id));
        const extra = saved.profile.motions.filter(m => m.reviewed && !known.has(m.id));
        const files = new Set(extra.map(m => m.assetId));
        profile.motions.push(...extra);
        assets.push(...saved.assets.filter(a => files.has(a.id) && !assets.some(x => x.id === a.id)));
      } else if (!this.speakersForId(profile.id).length) {
        // Draft copies made before the first profile save share its original identity.
        this.db.prepare(
          "INSERT OR IGNORE INTO speaker_links(course_id,speaker_id,owner) " +
          "SELECT id,?,? FROM courses WHERE archived=0 AND json_extract(data,'$.speaker.id')=?",
        ).run(profile.id, owner, profile.id);
      }
      this.db.prepare(
        'INSERT INTO speakers(id,owner,name,data) VALUES(?,?,?,?) ON CONFLICT(id,owner) DO UPDATE SET name=excluded.name,data=excluded.data',
      ).run(profile.id, owner, profile.name, JSON.stringify({ profile, assets }));
      this.linkSpeaker(course, owner);
      this.syncSpeaker(profile.id, owner);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  loadSpeaker(courseId: string, speakerId: string, owner: string): Course {
    const saved = this.speakerRecord(speakerId, owner);
    if (!saved) throw new Error('当前账号无权使用此讲师');
    const { profile, assets } = saved;
    const current = this.get(courseId);
    const same = current.speaker.id === speakerId && this.speakerOwner(current) === owner;
    const idle = assets.find(a => a.id === profile.idleAssetId)?.sha256;
    profile.motions = profile.motions.filter(m => m.reviewed && (m.origin === 'local' || m.idleHash === idle));
    const mapped = new Map<string, string>();
    for (const asset of profileMedia(profile, assets)) {
      const added = this.addAsset(
        courseId,
        path.join(this.speakerFolder(speakerId, owner), path.basename(asset.relativePath)),
        asset.kind,
        asset.info,
        asset.name,
      );
      mapped.set(asset.id, added.id);
    }
    for (const key of [
      'imageAssetId',
      'originalPortraitId',
      'idleAssetId',
      'videoAssetId',
      'voiceAssetId',
    ] as const)
      if (profile[key]) profile[key] = mapped.get(profile[key]!);
    profile.motions = profile.motions.map((m) => ({ ...m, assetId: mapped.get(m.assetId)! }));
    if (profile.savedCuts) {
      profile.savedCuts = profile.savedCuts.map((cut) => ({ ...cut, sourceId: mapped.get(cut.sourceId)! }));
    }
    const course = this.get(courseId);
    if (same) {
      const ids = new Set(profile.motions.map(m => m.id));
      profile.motions.push(...course.speaker.motions.filter(m => !ids.has(m.id)));
    }
    course.speaker = profile;
    for (const key of ['authorization', 'authorized', 'authorizationAssetId'])
      delete (course.speaker as unknown as Record<string, unknown>)[key];
    return this.save(course, true, undefined, { owner });
  }
  courseRoot(id: string): string {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('无效的课程标识');
    return inside(this.root, `courses/${id}`);
  }
  assetPath(courseId: string, assetId: string): string {
    const course = this.get(courseId);
    const a = course.assets.find((a) => a.id === assetId);
    if (!a) throw new Error('素材不存在');
    return inside(this.courseRoot(courseId), a.relativePath);
  }
  addAsset(
    courseId: string,
    source: string,
    kind: AssetKind,
    info: MediaInfo = { warnings: [] },
    name = path.basename(source),
  ): Asset {
    if (!statSync(source).isFile()) throw new Error('请选择文件');
    const hash = createHash('sha256').update(readFileSync(source)).digest('hex');
    const existing = this.get(courseId).assets.find((a) => {
      if (a.sha256 !== hash || a.kind !== kind) return false;
      const stored = inside(this.courseRoot(courseId), a.relativePath);
      return existsSync(stored) && fileDigest(stored) === hash;
    });
    if (existing) {
      if (kind === 'video' && info.transparent && !existing.info.transparent) {
        this.mutate(courseId, (c) => {
          const match = c.assets.find((a) => a.id === existing.id)!;
          match.info = { ...match.info, ...info };
        });
        return { ...existing, info: { ...existing.info, ...info } };
      }
      return existing;
    }
    const id = randomUUID();
    const ext =
      path
        .extname(source)
        .toLowerCase()
        .replace(/[^.a-z0-9]/g, '') || '.bin';
    const relativePath = `assets/${id}${ext}`;
    const target = inside(this.courseRoot(courseId), relativePath);
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(source, target);
    const asset: Asset = {
      id,
      name,
      kind,
      relativePath,
      sha256: hash,
      info,
      createdAt: new Date().toISOString(),
    };
    this.mutate(courseId, (c) => c.assets.push(asset));
    return asset;
  }
  settings(): DesktopSettings {
    const row = this.db.prepare("SELECT value FROM settings WHERE key='desktop'").get() as
      { value: string } | undefined;
    return {
      cloudUrl: 'http://127.0.0.1:8787',
      ffmpegPath: process.env.FFMPEG_PATH ?? '',
      ffprobePath: process.env.FFPROBE_PATH ?? '',
      sofficePath: process.env.SOFFICE_PATH ?? '',
      exportDirectory: '',
      ...(row ? JSON.parse(row.value) : {}),
      ...(process.env.MOOC_MEDIA_VERSION ? {
        ffmpegPath: process.env.FFMPEG_PATH, ffprobePath: process.env.FFPROBE_PATH,
      } : {}),
    };
  }
  saveSettings(settings: DesktopSettings) {
    this.db
      .prepare(
        "INSERT INTO settings(key,value) VALUES('desktop',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
      .run(JSON.stringify(settings));
  }
  secret(key: string): string | undefined {
    return (
      this.db.prepare('SELECT value FROM settings WHERE key=?').get(key) as { value: string } | undefined
    )?.value;
  }
  setSecret(key: string, value: string) {
    this.db
      .prepare(
        'INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
      )
      .run(key, value);
  }
  runningTasks(): LocalTask[] {
    return this.db.prepare("SELECT data FROM tasks WHERE json_extract(data,'$.status')='running' ORDER BY rowid DESC")
      .all().map(row => JSON.parse(String(row.data)));
  }
  taskPage(page: number) {
    const total = Number(this.db.prepare('SELECT COUNT(*) n FROM tasks').get()!.n);
    const items: LocalTask[] = this.db.prepare('SELECT data FROM tasks ORDER BY rowid DESC LIMIT ? OFFSET ?')
      .all(pageSize, page * pageSize).map(row => JSON.parse(String(row.data)));
    return { items, total };
  }
  setTask(task: LocalTask, interrupted = false) {
    const saved = interrupted ? task : recordTask(task);
    this.db
      .prepare('INSERT INTO tasks(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
      .run(task.id, JSON.stringify(saved));
  }
  remote(key: string): string | undefined {
    return (
      this.db.prepare('SELECT job_id FROM remote_jobs WHERE key=?').get(key) as { job_id: string } | undefined
    )?.job_id;
  }
  setRemote(key: string, jobId: string, hash: string) {
    this.db
      .prepare(
        'INSERT INTO remote_jobs(key,job_id,input_hash) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET job_id=excluded.job_id,input_hash=excluded.input_hash',
      )
      .run(key, jobId, hash);
  }
  private *renderFiles(course: Course) {
    for (const hash of new Set(
      course.artifacts.filter((a) => a.stage === 'composition').map((a) => a.fingerprint),
    )) {
      if (!/^[a-f0-9]{64}$/.test(hash)) continue;
      for (const name of ['page.wav', 'presenter.webm', 'presenter.mp4', 'cues.json']) {
        const relative = `renders/${hash}/${name}`,
          file = inside(this.courseRoot(course.id), relative);
        if (existsSync(file)) yield relative;
      }
    }
  }
  exportArchive(id: string, output: string) {
    const course = this.get(id);
    const voiceSignatures = { ...course.speaker.voiceSignatures };
    for (const [model, voice] of Object.entries(course.speaker.voiceIds))
      if (voice) voiceSignatures[model as keyof typeof voiceSignatures] = fingerprint(voice);
    const entries: Record<string, Uint8Array> = {
      'course.json': strToU8(
        JSON.stringify(
          {
            ...course,
            batches: course.batches?.map(batch => {
              const speaker = batch.settings.speaker;
              const signatures = { ...speaker.voiceSignatures };
              for (const [model, id] of Object.entries(speaker.voiceIds))
                if (id) signatures[model as keyof typeof signatures] = fingerprint(id);
              return { ...batch, settings: { ...batch.settings, speaker: { ...speaker, voiceIds: {}, voiceSignatures: signatures } } };
            }),
            speaker: { ...course.speaker, voiceIds: {}, voiceSignatures },
          },
          null,
          2,
        ),
      ),
    };
    for (const asset of course.assets)
      entries[asset.relativePath] = new Uint8Array(readFileSync(this.assetPath(id, asset.id)));
    const manifest: Record<string, string> = {};
    for (const relative of this.renderFiles(course)) {
      const bytes = readFileSync(inside(this.courseRoot(id), relative));
      entries[relative] = bytes;
      manifest[relative] = createHash('sha256').update(bytes).digest('hex');
    }
    entries['render-manifest.json'] = strToU8(JSON.stringify(manifest));
    writeFileSync(output, zipSync(entries, { level: 0 }));
  }
  importArchive(file: string, owner = 'local'): Course {
    if (statSync(file).size > 2 * 1024 ** 3) throw new Error('工程包超过 2GB，请使用原工程目录备份。');
    let total = 0;
    const files = unzipSync(new Uint8Array(readFileSync(file)), {
      filter: (f) => {
        total += f.originalSize;
        if (total > 4 * 1024 ** 3 || f.originalSize > 2 * 1024 ** 3)
          throw new Error('工程包解压大小超过限制');
        return true;
      },
    });
    if (!files['course.json']) throw new Error('不是有效的慕课工程包');
    let course = readCourse(strFromU8(files['course.json']));
    if (course.schemaVersion !== 1 || !Array.isArray(course.slides) || !Array.isArray(course.assets))
      throw new Error('不支持的工程版本');
    course = this.forConnectedModels(course);
    course.id = randomUUID();
    course.revision = 0;
    course.updatedAt = new Date().toISOString();
    course.speaker.voiceIds = {};
    const root = this.courseRoot(course.id);
    mkdirSync(root, { recursive: true });
    for (const asset of course.assets) {
      if (!/^assets\/[a-f0-9-]{36}\.[a-z0-9]+$/.test(asset.relativePath)) throw new Error('工程素材路径无效');
      const bytes = files[asset.relativePath];
      if (!bytes || createHash('sha256').update(bytes).digest('hex') !== asset.sha256)
        throw new Error(`素材校验失败：${asset.name}`);
      const target = inside(root, asset.relativePath);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, bytes);
    }
    const manifest = files['render-manifest.json']
      ? JSON.parse(strFromU8(files['render-manifest.json']))
      : {};
    for (const [relative, hash] of Object.entries(manifest)) {
      if (!/^renders\/[a-f0-9]{64}\/(page\.wav|presenter\.(?:mp4|webm)|cues\.json)$/.test(relative))
        throw new Error('工程渲染缓存路径无效');
      const bytes = files[relative];
      if (!bytes || createHash('sha256').update(bytes).digest('hex') !== hash)
        throw new Error('渲染缓存校验失败');
      const target = inside(root, relative);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, bytes);
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const library = importLayouts([course], this.layoutLibrary());
      this.setSecret('layout-library', JSON.stringify(library));
      if (this.speakerRecord(course.speaker.id, owner)) this.linkSpeaker(course, owner);
      this.syncSpeaker(course.speaker.id, this.speakerOwner(course), course);
      this.db.prepare('INSERT INTO courses(id,data) VALUES(?,?)').run(course.id, JSON.stringify(course));
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return course;
  }
  close() {
    this.db.close();
  }
}
