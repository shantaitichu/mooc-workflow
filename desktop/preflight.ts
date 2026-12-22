import { statSync, statfsSync } from 'node:fs';
import { fileDigest } from '../shared/media-tools';
import { compositionFor, currentArtifact, heyGemSource, segmentsFor, speechFor } from '../shared/domain';
import type { Asset, Course, ProductionMode, Slide } from '../shared/types';
import type { WorkspaceStore } from './store';
import { probe } from './media';
import { findTool } from './process';

// This is the in-memory snapshot only. A damaged generated file is skipped on retry;
// never delete a historical asset or silently replace an original recording.
export async function preflight(
  store: WorkspaceStore,
  course: Course,
  slide: Slide,
  mode: ProductionMode,
  checked: Map<string, string>,
  signal: AbortSignal,
) {
  const tool = await findTool('ffprobe', store.settings().ffprobePath);
  if (!tool) throw new Error('找不到 FFprobe，请检查媒体工具路径。');
  const disk = statfsSync(store.courseRoot(course.id));
  if (disk.bavail * disk.bsize < 256 * 1024 * 1024)
    throw new Error('工程磁盘可用空间不足 256 MiB，请清理空间后继续本页。');
  const assets = new Map(course.assets.map((a) => [a.id, a]));
  function verify(asset: Asset) {
    signal.throwIfAborted();
    const file = store.assetPath(course.id, asset.id);
    const st = statSync(file);
    const stamp = st.mtimeMs + '/' + st.size;
    if (!st.isFile() || !st.size) throw new Error('文件为空');
    if (checked.get(asset.id) !== stamp) {
      if (asset.sha256 && fileDigest(file) !== asset.sha256) throw new Error('文件内容已变更');
      checked.set(asset.id, stamp);
    }
    return file;
  }
  const existing = currentArtifact(course, slide, 'composition');
  const audio = currentArtifact(course, slide, 'audio');
  const video = currentArtifact(course, slide, 'video');
  const parts = segmentsFor(slide).map((seg) => currentArtifact(course, slide, 'audio', seg));
  for (const a of [existing, audio, video, ...parts]) {
    if (!a) continue;
    try {
      verify(assets.get(a.assetId)!);
    } catch {
      signal.throwIfAborted();
      course.artifacts = course.artifacts.filter((x) => x.id !== a.id);
    }
  }
  const required = new Map<string, string>();
  function need(id: string | undefined, role: string) {
    if (id) required.set(id, role);
  }
  if (
    mode !== 'audio' &&
    currentArtifact(course, slide, 'composition')?.model !== undefined &&
    currentArtifact(course, slide, 'composition')?.model !== 'ffmpeg-1080p25'
  )
    return tool;
  if (!currentArtifact(course, slide, 'audio')) {
    need(slide.recordedAudioId, '本页录音');
    if (slide.keepBackgroundAudio) need(slide.backgroundAssetId, '演示原声');
    if (
      !slide.recordedAudioId &&
      !slide.keepBackgroundAudio &&
      speechFor(course, slide).model === 'index-tts2' &&
      segmentsFor(slide).some((seg) => !currentArtifact(course, slide, 'audio', seg))
    )
      need(course.speaker.voiceAssetId, '音色参考');
  }
  if (mode !== 'audio') {
    const settings = compositionFor(course, slide);
    if (settings.layout !== 'presenter') need(slide.assetId, '课件画面');
    need(settings.logoAssetId, '标志图片');
    need(slide.backgroundAssetId, '背景素材');
    if (
      settings.layout !== 'slides' &&
      !slide.keepBackgroundAudio &&
      !currentArtifact(course, slide, 'video')
    ) {
      if (slide.videoModel === 'heygem-local') need(heyGemSource(course)?.id, '讲师参考');
      else
        need(
          slide.videoModel === 'omnihuman-1.5' ? course.speaker.imageAssetId : course.speaker.idleAssetId,
          '讲师参考',
        );
      const motions = slide.motionTrack?.length ? slide.motionTrack.map((x) => x.motionId) : [slide.motionId];
      for (const id of motions)
        if (id) need(course.speaker.motions.find((x) => x.id === id)?.assetId, '讲师动作');
    }
  }
  for (const [id, label] of required) {
    try {
      const asset = assets.get(id);
      if (!asset) throw new Error('工程缺少素材记录');
      const file = verify(asset);
      const info = await probe(file, tool);
      const needsAudio =
        asset.kind === 'audio' ||
        id === slide.recordedAudioId ||
        id === course.speaker.voiceAssetId ||
        (id === slide.backgroundAssetId && slide.keepBackgroundAudio);
      if (needsAudio && (!info.hasAudio || !info.durationMs)) throw new Error('没有有效音轨');
      if (asset.kind === 'image' || asset.kind === 'slide' || asset.kind === 'video') {
        if (!info.width || !info.height) throw new Error('没有有效画面');
        if (asset.kind === 'video' && (!info.durationMs || !info.fps)) throw new Error('视频时长或帧率无效');
        if (
          id === slide.backgroundAssetId &&
          asset.kind === 'video' &&
          (slide.backgroundStartMs >= info.durationMs! ||
            (slide.backgroundEndMs ?? 0) > info.durationMs! + 40)
        )
          throw new Error('裁剪范围超出视频时长');
      }
    } catch (e) {
      signal.throwIfAborted();
      throw new Error(
        label + '检查失败，请重新导入或更换素材。' + (e instanceof Error ? e.message : String(e)).slice(-180),
      );
    }
  }
  return tool;
}
