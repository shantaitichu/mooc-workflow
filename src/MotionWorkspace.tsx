import { GesturePreview } from './GesturePreview';
import { Duration, Paged } from './Pagination';
import { useEffect, useState } from 'react';
import { ArrowRight, Clapperboard, FolderOpen, RefreshCw, Trash2 } from 'lucide-react';
import type { LocalModelStatus, LocalTask, Course, MotionAsset } from '../shared/types';
import { readyMotion } from '../shared/domain';
import { removeLibraryMotion } from '../shared/edit-timeline';
import { FrameInput } from './FrameInput';
import { OpenMediaLocation } from './OpenMediaLocation';
import { snapMs } from '../shared/motion-track';
import { api } from './api';
import './motion-workspace.css';

interface Props {
  localPresenter: boolean;
  h3?: LocalModelStatus;
  activeTask?: LocalTask;
  course: Course;
  accountId?: string;
  busy: string;
  run: (label: string, action: (course: Course) => Promise<void>) => Promise<void>;
  goTo: (view: 'speaker' | 'editor' | 'settings') => void;
}

function MotionOptions({
  motion,
  busy,
  save,
}: {
  motion: MotionAsset;
  busy: boolean;
  save: (name: string, loopable: boolean) => void;
}) {
  const [name, setName] = useState(motion.name),
    [loopable, setLoopable] = useState(motion.loopable);
  useEffect(() => {
    setName(motion.name);
    setLoopable(motion.loopable);
  }, [motion.name, motion.loopable]);
  return (
    <details className="motion-options">
      <summary>素材设置</summary>
      <label>
        动作名称
        <input maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        <input type="checkbox" checked={loopable} onChange={(e) => setLoopable(e.target.checked)} />
        可在整页重复播放
      </label>
      <button
        className="button"
        disabled={busy || !name.trim() || (name.trim() === motion.name && loopable === motion.loopable)}
        onClick={() => save(name.trim(), loopable)}
      >
        保存素材设置
      </button>
    </details>
  );
}

export function MotionWorkspace({
  course,
  localPresenter,
  h3,
  activeTask,
  accountId,
  busy,
  run,
  goTo,
}: Props) {
  const idle = course.assets.find((a) => a.id === course.speaker.idleAssetId && a.info.transparent);
  const [description, setDescription] = useState('');
  const [gestureName, setGestureName] = useState('');
  const [message, setMessage] = useState('');
  useEffect(() => {
    setMessage('');
    setDescription('');
    setGestureName('');
  }, [course.speaker.id]);

  const available = course.speaker.motions.filter((m) => m.reviewed && readyMotion(course, m));
  const pending = course.speaker.motions
    .filter((m) => m.h3Prompt && !m.reviewed && readyMotion(course, m))
    .reverse();
  const archived = course.speaker.motions.filter((m) => !available.includes(m) && !pending.includes(m));
  function remove(motion: MotionAsset) {
    const count = course.slides.filter(
      (s) => s.motionId === motion.id || s.motionTrack?.some((c) => c.motionId === motion.id),
    ).length;
    if (
      !window.confirm(
        (motion.reviewed
          ? '从讲师动作库删除「' + motion.name + '」？所有使用该档案的课程都会移除此动作。'
          : '删除本课样片「' + motion.name + '」？') +
          (count ? '同时移除本课 ' + count + ' 页中的动作标记。' : ''),
      )
    )
      return;
    void run('删除动作', async (c) => {
      const next = structuredClone(c);
      removeLibraryMotion(next, motion.id);
      await api.saveCourse(next);
    });
  }
  function saveAnchor(id: string, ms: number) {
    void run('保存动作关键帧', async (c) => {
      const next = structuredClone(c);
      const motion = next.speaker.motions.find((m) => m.id === id);
      if (!motion) throw new Error('动作已移除。');
      motion.anchorMs = ms;
      await api.saveCourse(next);
    });
  }
  function restore(m: MotionAsset) {
    void run('恢复动作', async (c) => {
      const copy = structuredClone(c);
      const clip = copy.speaker.motions.find((n) => n.id === m.id);
      if (!clip || !readyMotion(copy, clip)) throw new Error('待机形象已更换，请重新制作动作。');
      clip.reviewed = true;
      await api.saveCourse(copy);
    });
  }
  return (
    <div className="motion-workspace">
      {localPresenter && (
        <section className="card gesture-maker" aria-label="描述生成动作">
          <header>
            <h2>描述生成动作</h2>
            <span>MiniMax H3 · 本地首尾帧 · 40 步</span>
          </header>
          <p>用一句话描述一个手势。讲师从待机姿势开始，在第 2 秒附近完成主要动作，再自然收回。</p>
          <div className="gesture-fields">
            <label>
              动作名称（可选）
              <input
                value={gestureName}
                maxLength={60}
                placeholder="双手展开"
                onChange={(e) => setGestureName(e.target.value)}
              />
            </label>
            <label>
              动作描述
              <textarea
                rows={2}
                maxLength={300}
                value={description}
                placeholder="双手向两侧轻轻展开，掌心向上，略作停留后自然收回。"
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
          </div>
          <footer>
            <span>4 秒 · 25 帧/秒 · 透明背景 · 无声 · 验收后跨课共享
              {idle?.info.width === 960 && idle.info.height === 960 && ' · 原生 960 × 960'}
            </span>
            <button
              className="button primary"
              disabled={
                !!busy || !!activeTask || !h3?.available || !idle || !accountId || !description.trim()
              }
              onClick={() =>
                void run('提交动作', async (c) => {
                  await api.generateGesture(c.id, description.trim(), gestureName.trim());
                  setMessage('');
                })
              }
            >
              生成动作样片
            </button>
          </footer>
          {!h3?.available ? (
            <p role="status">当前服务器尚未就绪，请检查 MiniMax H3 首尾帧权重和后台配置。</p>
          ) : !idle ? (
            <button className="button" onClick={() => goTo('speaker')}>
              先设置透明待机视频
            </button>
          ) : !accountId ? (
            <button className="button" onClick={() => goTo('settings')}>
              登录本地模型服务器
            </button>
          ) : (
            activeTask && (
              <p role="status">
                {activeTask.label} · {activeTask.message} · <Duration task={activeTask} />
              </p>
            )
          )}
        </section>
      )}
      {!!pending.length && (
        <section className="motion-shelf" aria-label="待验收动作">
          <header>
            <h2>
              待验收动作 <small>仅本课 · {pending.length} 段</small>
            </h2>
          </header>
          <div className="motion-card-grid">
            <Paged label="待验收动作" rows={pending} size={4}>
              {(m) => (
                <article className="motion-item" key={m.id}>
                  <video
                    className="alpha-preview"
                    controls
                    muted
                    loop={!m.h3Prompt}
                    preload="metadata"
                    src={api.mediaUrl(course.id, m.assetId)}
                  />
                  <div>
                    <strong>{m.name}</strong>
                    <button
                      aria-label={'删除待验收动作' + m.name}
                      disabled={!!busy}
                      onClick={() => remove(m)}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                  <p className="gesture-prompt">{m.h3Prompt}</p>
                  <GesturePreview course={course} motion={m} />
                  <button className="button primary" disabled={!!busy} onClick={() => restore(m)}>
                    验收并加入动作库
                  </button>
                  <button
                    className="button"
                    onClick={() => {
                      setDescription(m.h3Prompt!);
                      setGestureName(m.name);
                      document.querySelector('.gesture-maker')?.scrollIntoView({ block: 'center' });
                    }}
                  >
                    沿用描述
                  </button>
                </article>
              )}
            </Paged>
          </div>
        </section>
      )}
      {message && (
        <p role="status" className="motion-result-message">
          {message}
        </p>
      )}
      <section className="motion-shelf" aria-label="动作库">
        <header>
          <h2>
            <Clapperboard size={18} /> 讲师动作库 <small>{available.length} 段</small>
          </h2>
          <button
            className="button"
            disabled={!!busy}
            title="选择已剪好的透明背景视频，直接加入动作库"
            onClick={() =>
              void run('导入成品动作', async (c) => {
                const result = await api.importAsset(c.id, 'video');
                if (result) {
                  await api.addLocalMotion(c.id, result.asset.id);
                  setMessage('片段已加入动作库。');
                }
              })
            }
          >
            导入成品动作
          </button>
          <button className="button" onClick={() => goTo('editor')}>
            去课程编排 <ArrowRight size={14} />
          </button>
        </header>
        <p className="motion-sharing-note">
          动作名称、关键帧和循环设置随讲师档案同步。生成的动作只在待机视频匹配时可用。
        </p>
        {available.length ? (
          <div className="motion-card-grid">
            <Paged label="可用动作" rows={available} size={6}>
              {(m) => {
                const asset = course.assets.find((a) => a.id === m.assetId)!;
                return (
                  <article key={m.id} className="motion-item">
                    <video
                      className="alpha-preview"
                      controls
                      muted
                      loop={!m.h3Prompt}
                      preload="metadata"
                      src={api.mediaUrl(course.id, m.assetId)}
                    />
                    <div>
                      <strong>{m.name}</strong>
                      <span>
                        {((asset.info.durationMs ?? 0) / 1000).toFixed(2)} 秒 ·{' '}
                        {m.h3Prompt ? 'MiniMax H3' : m.origin === 'local' ? '原始片段' : '待机衔接素材'}
                      </span>
                      <button
                        aria-label="删除动作"
                        title={'删除「' + m.name + '」'}
                        disabled={!!busy}
                        onClick={() => remove(m)}
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                    {m.h3Prompt && <GesturePreview course={course} motion={m} />}
                    <OpenMediaLocation courseId={course.id} id={asset.id} />
                    <div className="motion-anchor">
                      <FrameInput
                        label="动作关键帧（素材内秒）"
                        min={0}
                        max={Math.max(0, snapMs(asset.info.durationMs ?? 40) - 40)}
                        value={m.anchorMs ?? 0}
                        onCommit={(ms) => saveAnchor(m.id, ms)}
                      />
                      <button
                        className="button"
                        disabled={!!busy}
                        onClick={(e) => {
                          const video = e.currentTarget.closest('article')?.querySelector('video');
                          if (!video) return;
                          video.pause();
                          saveAnchor(
                            m.id,
                            Math.min(
                              Math.max(0, snapMs(asset.info.durationMs ?? 40) - 40),
                              snapMs(video.currentTime * 1000),
                            ),
                          );
                        }}
                      >
                        将预览当前帧设为关键帧
                      </button>
                    </div>
                    <MotionOptions
                      motion={m}
                      busy={!!busy}
                      save={(name, loopable) => {
                        void run('保存素材设置', async (c) => {
                          const next = structuredClone(c),
                            motion = next.speaker.motions.find((item) => item.id === m.id);
                          if (!motion) throw new Error('此动作已删除。');
                          motion.name = name;
                          motion.loopable = loopable;
                          await api.saveCourse(next);
                        });
                      }}
                    />
                  </article>
                );
              }}
            </Paged>
          </div>
        ) : (
          <div className="motion-shelf-empty">
            <FolderOpen size={22} />
            <span>{localPresenter ? '验收生成的动作或导入成品动作后，即可在课程制作中编排。' : '导入成品动作后，即可在课程制作中编排。'}</span>
          </div>
        )}
      </section>
      {!!archived.length && (
        <details className="motion-archive">
          <summary>历史素材与待处理片段（{archived.length}）</summary>
          <div className="motion-card-grid">
            <Paged label="历史动作" rows={archived} size={6}>
              {(m) => {
                const asset = course.assets.find((a) => a.id === m.assetId);
                return (
                  <article className="motion-item" key={m.id}>
                    {asset?.info.transparent && (
                      <video
                        controls
                        muted
                        preload="none"
                        className="alpha-preview"
                        src={api.mediaUrl(course.id, m.assetId)}
                      />
                    )}
                    <div>
                      <strong>{m.name}</strong>
                      <span>
                        {!asset?.info.transparent
                          ? '待移除背景'
                          : readyMotion(course, m)
                            ? '已生成，待加入课程'
                            : '需要与当前待机重新衔接'}
                      </span>
                      <button aria-label="删除历史动作" disabled={!!busy} onClick={() => remove(m)}>
                        <Trash2 size={15} />
                      </button>
                    </div>
                    {asset && <OpenMediaLocation courseId={course.id} id={asset.id} />}
                    {readyMotion(course, m) ? (
                      <button className="button" disabled={!!busy} onClick={() => restore(m)}>
                        加入动作库
                      </button>
                    ) : (
                      !localPresenter &&
                      !asset?.info.transparent &&
                      asset && (
                        <button
                          className="button"
                          disabled={!!busy}
                          onClick={() => {
                            if (window.confirm('按 ¥1/分钟移除旧素材背景？'))
                              void run('处理旧素材', async (c) => {
                                await api.prepareActorVideo(c.id, asset.id, 'candidate', m.id);
                              });
                          }}
                        >
                          <RefreshCw size={14} /> 移除背景
                        </button>
                      )
                    )}
                  </article>
                );
              }}
            </Paged>
          </div>
        </details>
      )}
    </div>
  );
}
