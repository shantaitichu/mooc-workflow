import { constants, copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { canonical } from '../shared/domain';
import { fileDigest } from '../shared/media-tools';
import type { Asset, Course, MotionAsset, SpeakerProfile } from '../shared/types';

export interface SpeakerRecord {
  profile: SpeakerProfile;
  assets: Asset[];
}

export interface MotionTarget extends SpeakerRecord {
  // A saved speaker stores media directly in its folder. Course media lives in assets/.
  folder: string;
  course?: Course;
}

export function profileMedia(profile: SpeakerProfile, assets: Asset[]) {
  const used = new Set([
    profile.idleAssetId, profile.videoAssetId, profile.voiceAssetId, profile.imageAssetId,
    profile.originalPortraitId, ...profile.motions.map(m => m.assetId),
    ...(profile.savedCuts ?? []).map(cut => cut.sourceId),
  ]);
  return assets.filter(a => String(a.kind) !== 'authorization' && used.has(a.id));
}

export function courseTarget(course: Course, root: string): MotionTarget {
  return { profile: course.speaker, assets: course.assets, course, folder: path.join(root, 'assets') };
}

function mediaFile(target: MotionTarget, asset: Asset) {
  if (!/^assets\/[a-f0-9-]{36}\.[a-z0-9]+$/.test(asset.relativePath)) throw new Error('动作文件路径无效。');
  return path.join(target.folder, path.basename(asset.relativePath));
}

function publishable(target: MotionTarget, motion: MotionAsset) {
  const asset = target.assets.find(a => a.id === motion.assetId);
  if (!motion.reviewed || !asset?.info.transparent || asset.kind !== 'video') return;
  if (motion.origin !== 'local' && !motion.idleHash) return;
  return asset;
}

// Keep project exports independent. A peer receives a normal project asset with its own ID,
// and a stable motion ID so existing slide cues and historical batch snapshots stay intact.
function attach(target: MotionTarget, source: MotionTarget, asset: Asset): Asset {
  const existing = target.assets.find(a => a.kind === 'video' && a.sha256 === asset.sha256 &&
    existsSync(mediaFile(target, a)) && fileDigest(mediaFile(target, a)) === a.sha256);
  if (existing) {
    if (!existing.info.transparent) existing.info = { ...existing.info, ...asset.info };
    return existing;
  }
  const file = mediaFile(source, asset);
  if (!existsSync(file) || fileDigest(file) !== asset.sha256)
    throw new Error('动作文件缺失或已更改，无法共享「' + asset.name + '」。');
  const id = randomUUID();
  const next = { ...asset, id, relativePath: 'assets/' + id + path.extname(file) };
  mkdirSync(target.folder, { recursive: true });
  // Use copy-on-write when supported, never hard links that could corrupt other projects.
  copyFileSync(file, mediaFile(target, next), constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
  target.assets.push(next);
  return next;
}

export function motionsChanged(before: Course, after: Course) {
  return before.speaker.id !== after.speaker.id || before.speaker.idleAssetId !== after.speaker.idleAssetId ||
    canonical(before.speaker.motions) !== canonical(after.speaker.motions);
}

// Called within the workspace write transaction. Only an explicit edit of an existing
// motion overrides library settings. A stale profile or restored revision can only add.
export function syncMotions(targets: MotionTarget[], edit?: { before: Course; after: Course }) {
  const removed = new Set<string>();
  const changed = new Set<string>();
  if (edit && edit.before.speaker.id === edit.after.speaker.id) {
    const previous = new Map(edit.before.speaker.motions.map(m => [m.id, m]));
    for (const m of edit.after.speaker.motions) {
      if (m.reviewed && canonical(previous.get(m.id)) !== canonical(m)) changed.add(m.id);
      previous.delete(m.id);
    }
    for (const m of previous.values()) if (m.reviewed) removed.add(m.id);
  }
  const entries = new Map<string, { source: MotionTarget; motion: MotionAsset; asset: Asset }>();
  for (const source of targets) {
    for (const motion of source.profile.motions) {
      if (removed.has(motion.id)) {
        if (source.course?.slides.some(s => s.motionId === motion.id || s.motionTrack?.some(c => c.motionId === motion.id)))
          throw new Error('「' + source.course.title + '」正在使用「' + motion.name + '」。请先移除该课的动作标记。');
        continue;
      }
      const asset = publishable(source, motion);
      if (!asset) continue;
      const prior = entries.get(motion.id);
      if (prior && prior.asset.sha256 !== asset.sha256)
        throw new Error('「' + motion.name + '」的动作标识与其他素材冲突，请检查讲师档案。');
      if (!prior || (source.course === edit?.after && changed.has(motion.id)))
        entries.set(motion.id, { source, motion, asset });
    }
  }

  const modified = new Set<MotionTarget>();
  for (const target of targets) {
    const profile = target.profile;
    const retained = profile.motions.filter(m => !removed.has(m.id) && (target.course || m.reviewed));
    if (retained.length !== profile.motions.length) modified.add(target);
    profile.motions = retained;
    const byId = new Map(retained.map((m, index) => [m.id, index]));
    const idle = target.assets.find(a => a.id === profile.idleAssetId)?.sha256;
    for (const { source, motion, asset } of entries.values()) {
      if (source === target) continue;
      const index = byId.get(motion.id);
      const current = index === undefined ? undefined : retained[index];
      // A generated gesture has to return to the exact idle frames it was built for.
      // Keep variants in the profile without offering mismatched gestures in another course.
      if (!current && target.course && motion.origin !== 'local' && motion.idleHash !== idle) continue;
      if (current && !current.reviewed) continue;
      const local = current && target.assets.find(a => a.id === current.assetId && a.sha256 === asset.sha256);
      const attached = local ?? attach(target, source, asset);
      const copy = { ...motion, assetId: attached.id };
      if (canonical(current) === canonical(copy)) continue;
      if (index === undefined) {
        if (retained.length >= 100) throw new Error('讲师「' + profile.name + '」的动作库已满，请先清理不用的动作。');
        retained.push(copy);
      } else retained[index] = copy;
      modified.add(target);
    }
  }
  return modified;
}
