import './edit-timeline.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Undo2,
  Redo2,
  Magnet,
  Crosshair,
  Clapperboard,
  Mic,
  Activity,
  Play,
  Pause,
  Volume2,
  VolumeX,
  SkipBack,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
} from 'lucide-react';
import { allowsActions, moveSentence, pageAt, reorderPage, type TimelinePage } from '../shared/edit-timeline';
import { readyMotion } from '../shared/domain';
import { lastMotionFrameMs, snapMs } from '../shared/motion-track';
import { Paged } from './Pagination';
import { useTimelineView } from './useTimelineView';
import { useTrackHistory } from './useTrackHistory';
import { useTrackDrag, type Clip, type DropPoint } from './useTrackDrag';
import { cuePosition } from '../shared/timeline-view';
import { FrameInput } from './FrameInput';
import type { Course } from '../shared/types';
import { api } from './api';
import type { EditTransport } from './useEditTransport';
export const timecode = (ms: number) => {
  const frames = Math.max(0, Math.floor(ms / 40));
  return [Math.floor(frames / 1500), Math.floor(frames / 25) % 60, frames % 25]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
};
export function EditTimeline({
  course,
  pages,
  selectedId,
  transport: t,
  update,
  wide,
  toggleWide,
}: {
  course: Course;
  pages: TimelinePage[];
  selectedId: string;
  transport: EditTransport;
  update: (edit: (c: Course) => void) => void;
  wide: boolean;
  toggleWide: () => void;
}) {
  const [local, setLocal] = useState(false),
    [magnet, setMagnet] = useState(true),
    [picked, setPicked] = useState(''),
    [notice, setNotice] = useState('');
  const history = useTrackHistory(course, update);
  const index = useMemo(() => new Map(pages.map((page, i) => [page.id, i])), [pages]);
  const currentIndex = index.get(selectedId) ?? 0;
  const p = pages[currentIndex],
    current = course.slides[currentIndex];
  const origin = local ? p.start : 0;
  const length = Math.max(40, local ? p.end - p.start : t.total);
  const view = useTimelineView(origin, length, t.time, t.playing, local ? p.id : course.id);
  const { axis, viewport, zoom, maxZoom, changeZoom, point, start, end } = view;
  const shown = useMemo(
    () => (local ? [p] : pages.filter((page) => page.end >= start && page.start <= end)),
    [local, p, pages, start, end],
  );
  const lib = useMemo(
    () => course.speaker.motions.filter((m) => m.reviewed && readyMotion(course, m)),
    [course],
  );
  const motions = useMemo(
    () => new Map(course.speaker.motions.map((m) => [m.id, m])),
    [course.speaker.motions],
  );
  const selected = current.motionTrack?.find((c) => c.id === picked);
  const percent = (ms: number) => (100 * ms) / length + '%';
  const clipWidth = (start: number, end: number) => ((end - start) * view.pixels) / length;
  function rect(start: number, end: number) {
    return { left: percent(start - origin), width: percent(end - start) };
  }
  function locate(item: Clip, x: number, shift: boolean): DropPoint {
    const ms = Math.max(origin, point(x) - (item.offset ?? 0));
    const dest = pageAt(pages, ms)!;
    const i = index.get(dest.id)!;
    const slide = course.slides[i];
    if (item.kind === 'page') {
      const cut = ms < (dest.start + dest.end) / 2 ? i : i + 1;
      return {
        dest: dest.id,
        before: pages[cut]?.id,
        at: pages[cut]?.start ?? dest.end,
        label: pages[cut] ? '插到第 ' + (cut + 1) + ' 页前' : '移至课末',
      };
    }
    if (item.kind === 'voice') {
      const before = dest.voices.find((v) => ms < (v.start + v.end) / 2);
      return {
        dest: dest.id,
        before: before?.id,
        at: before?.start ?? dest.voiceEnd,
        label: '第 ' + (i + 1) + ' 页 · 插入口播',
        error: slide.recordedAudioId || slide.keepBackgroundAudio ? '整段录音不能插入口播句子。' : undefined,
      };
    }
    const pos = cuePosition(dest, ms, t.time, magnet && !shift ? (8 * length) / view.pixels : 0);
    const error = !allowsActions(course, slide)
      ? '此页无法叠加动作。'
      : !pos.valid
        ? '请移到口播结束前。'
        : slide.motionTrack?.some((c) => c.id !== item.id && c.startMs === pos.at - dest.start)
          ? '此帧已有动作。'
          : undefined;
    return { dest: dest.id, at: pos.at, label: pos.snapped ? '吸附' : '动作', anchor: pos.snapped, error };
  }
  function place(id: string, ms: number, originalPage?: string, cueId?: string) {
    const dest = pageAt(pages, ms);
    if (!dest) return;
    const slide = course.slides.find((s) => s.id === dest.id)!,
      at = snapMs(ms - dest.start);
    if (!allowsActions(course, slide)) {
      setNotice('此页的画面模式无法叠加动作。');
      return;
    }
    if (at >= dest.voiceEnd - dest.start || at > lastMotionFrameMs(dest.voiceEnd - dest.start)) {
      setNotice('请把动作放在口播结束前。');
      return;
    }
    if (slide.motionTrack?.some((c) => c.id !== cueId && c.startMs === at)) {
      setNotice('此帧已有动作，请更换起点。');
      return;
    }
    const key = cueId ?? crypto.randomUUID();
    const oldCue = course.slides.find((s) => s.id === originalPage)?.motionTrack?.find((c) => c.id === cueId);
    const anchorMs = oldCue ? oldCue.anchorMs : (lib.find((m) => m.id === id)?.anchorMs ?? 0);
    history.edit((c) => {
      const src = c.slides.find((s) => s.id === originalPage),
        target = c.slides.find((s) => s.id === dest.id)!;
      if (src) src.motionTrack = src.motionTrack?.filter((i) => i.id !== key);
      target.motionTrack = [
        ...(target.motionTrack ?? []),
        { id: key, motionId: id, startMs: at, anchorMs },
      ].sort((a, b) => a.startMs - b.startMs);
    });
    setPicked(key);
    setNotice('');
    t.seek(dest.start + at);
  }
  function drop(item: Clip, target: DropPoint) {
    if (target.error) {
      setNotice(target.error);
      return;
    }
    setNotice('');
    if (item.kind === 'page') history.edit((c) => reorderPage(c, item.id, target.before));
    if (item.kind === 'voice' && item.page)
      history.edit((c) => moveSentence(c, item.page!, item.id, target.dest, target.before));
    if (item.kind === 'asset') place(item.id, target.at);
    if (item.kind === 'cue') {
      const cue = course.slides.find((s) => s.id === item.page)?.motionTrack?.find((c) => c.id === item.id);
      if (cue) place(cue.motionId, target.at, item.page, item.id);
    }
  }
  const { start: drag, preview, suppressClick } = useTrackDrag(viewport, locate, drop, t.stop);
  function step(direction: 'undo' | 'redo') {
    t.stop();
    setNotice('');
    setPicked('');
    history.step(direction);
  }
  function removeCue() {
    if (!selected) return;
    t.stop();
    history.edit((c) => {
      const s = c.slides[currentIndex];
      s.motionTrack = s.motionTrack?.filter((m) => m.id !== selected.id);
    });
    setPicked('');
    setNotice('');
  }
  const seekFrame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(seekFrame.current), []);
  function scrub(x: number) {
    cancelAnimationFrame(seekFrame.current);
    const at = Math.min(length - 1, snapMs(point(x) - origin));
    seekFrame.current = requestAnimationFrame(() => t.seek(origin + at));
  }
  const activeVoice = p.voices.find((v) => v.start <= t.time && v.end > t.time);
  function seekLane(e: React.MouseEvent) {
    setPicked('');
    setNotice('');
    t.seek(origin + Math.min(length - 1, snapMs(point(e.clientX) - origin)));
  }
  return (
    <section
      className="edit-console"
      tabIndex={0}
      aria-label="多轨剪辑工作台"
      onDragStart={(event) => event.preventDefault()}
      onClickCapture={(event) => {
        if (suppressClick.current) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onKeyDown={(e) => {
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
        if ((e.ctrlKey || e.metaKey) && ['z', 'y'].includes(e.key.toLowerCase())) {
          e.preventDefault();
          step(e.shiftKey || e.key.toLowerCase() === 'y' ? 'redo' : 'undo');
          return;
        }
        if (e.key === 'Delete' && selected) {
          e.preventDefault();
          removeCue();
        }
        if (e.key === 'Home') {
          e.preventDefault();
          t.seek(origin);
        }
        if (e.key === 'End') {
          e.preventDefault();
          t.seek(origin + length - 1);
        }
        if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) {
          e.preventDefault();
          t.toggle();
        }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          const jump = (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1000 : 40);
          if (e.altKey && selected) {
            const at = Math.min(
              lastMotionFrameMs(p.voiceEnd - p.start),
              Math.max(0, selected.startMs + jump),
            );
            place(selected.motionId, p.start + at, p.id, selected.id);
          } else t.seek(Math.max(origin, Math.min(origin + length - 1, t.time + jump)));
        }
      }}
    >
      <header className="edit-toolbar">
        <strong>多轨剪辑</strong>
        <button title="回到起点 Home" aria-label="回到起点" onClick={() => t.seek(origin)}>
          <SkipBack size={14} />
        </button>
        <button className="transport-toggle" aria-label="播放预览" title="同步播放或暂停" onClick={t.toggle}>
          {t.playing ? <Pause size={15} /> : <Play size={15} />}
        </button>
        <output>
          {timecode(t.time)} <small>/ {timecode(t.total)}</small>
        </output>
        <button aria-label={t.muted ? '开启声音' : '静音'} onClick={() => t.setMuted(!t.muted)}>
          {t.muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
        </button>
        <button
          title="撤销剪辑 Ctrl+Z"
          aria-label="撤销剪辑"
          disabled={!history.valid.undo}
          onClick={() => step('undo')}
        >
          <Undo2 size={14} />
        </button>
        <button
          title="重做剪辑 Ctrl+Shift+Z"
          aria-label="重做剪辑"
          disabled={!history.valid.redo}
          onClick={() => step('redo')}
        >
          <Redo2 size={14} />
        </button>
        <div className="edit-view">
          <button
            aria-label="动作吸附"
            aria-pressed={magnet}
            title="吸附到句首和播放头，按 Shift 临时关闭"
            onClick={() => setMagnet(!magnet)}
          >
            <Magnet size={14} />
          </button>
          <select
            aria-label="时间轴范围"
            value={local ? 'page' : 'course'}
            onChange={(e) => setLocal(e.target.value === 'page')}
          >
            <option value="course">全课</option>
            <option value="page">当前页</option>
          </select>
          <button
            title="缩小时间轴"
            aria-label="缩小时间轴"
            disabled={zoom === 1}
            onClick={() => changeZoom(zoom / 2)}
          >
            <Minus size={13} />
          </button>
          <button className="zoom-reset" title="还原缩放" aria-label="还原缩放" onClick={() => changeZoom(1)}>
            {zoom}×
          </button>
          <button
            title="放大时间轴，也可按住 Ctrl 滚动鼠标滚轮"
            aria-label="放大时间轴"
            disabled={zoom === maxZoom}
            onClick={() => changeZoom(zoom * 2)}
          >
            <Plus size={13} />
          </button>
          <button
            title="定位到播放头"
            aria-label="定位到播放头"
            onClick={() => {
              const v = viewport.current!;
              v.scrollLeft = ((t.time - origin) / length) * v.scrollWidth - v.clientWidth / 2;
            }}
          >
            <Crosshair size={14} />
          </button>
          <button aria-label={wide ? '收起剪辑工作台' : '展开剪辑工作台'} onClick={toggleWide}>
            {wide ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
        </div>
      </header>
      <div className="edit-tracks">
        <div className="lane-labels">
          <div>时间尺</div>
          <div>
            <Clapperboard />
            视频主轨
          </div>
          <div>
            <Mic />
            逐句口播
          </div>
          <div>
            <Activity />
            人物动作
          </div>
        </div>
        <div className="edit-scroll" ref={viewport}>
          <div className="edit-content" style={{ width: zoom * 100 + '%' }}>
            <div
              ref={axis}
              className="edit-ruler"
              role="slider"
              tabIndex={0}
              aria-label="播放头"
              aria-valuemin={origin}
              aria-valuemax={origin + length}
              aria-valuenow={Math.round(t.time)}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                scrub(e.clientX);
              }}
              onPointerMove={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId)) scrub(e.clientX);
              }}
            >
              {view.ticks.map((at) => (
                <span key={at} style={{ left: percent(at - origin), width: percent(view.step) }}>
                  {timecode(at)}
                </span>
              ))}
            </div>
            <div className="edit-lane video-lane" aria-label="视频主轨" onClick={seekLane}>
              {shown.map((page) => (
                <button
                  key={page.id}
                  className={page.id === selectedId ? 'active' : ''}
                  style={rect(page.start, page.end)}
                  onPointerDown={(e) => {
                    if (!local) drag(e, { kind: 'page', id: page.id });
                  }}
                  title={
                    (local ? '' : '拖动调整页序 · ') +
                    '第 ' +
                    (index.get(page.id)! + 1) +
                    ' 页 · ' +
                    page.title
                  }
                >
                  {page.thumbnail && clipWidth(page.start, page.end) >= 110 && (
                    <img draggable={false} src={api.mediaUrl(course.id, page.thumbnail)} />
                  )}
                  {clipWidth(page.start, page.end) >= 66 ? (
                    <span>
                      {index.get(page.id)! + 1} · {page.title}
                    </span>
                  ) : (
                    clipWidth(page.start, page.end) >= String(index.get(page.id)! + 1).length * 6 + 3 && (
                      <small>{index.get(page.id)! + 1}</small>
                    )
                  )}
                </button>
              ))}
            </div>
            <div className="edit-lane voice-lane" aria-label="口播轨道" onClick={seekLane}>
              {shown.flatMap((page) =>
                page.voices
                  .filter((v) => v.end >= start && v.start <= end)
                  .map((v) => (
                    <button
                      key={page.id + v.id}
                      className={
                        (v.assetId ? 'voiced ' : 'estimated ') +
                        (t.time >= v.start && t.time < v.end ? 'active' : '')
                      }
                      style={rect(v.start, v.end)}
                      onPointerDown={(e) => {
                        if (v.editable) drag(e, { kind: 'voice', id: v.id, page: page.id });
                      }}
                      title={v.text + ' · ' + (v.editable ? '拖动排列，双击预听' : '整段原声，双击预听')}
                      onDoubleClick={() => t.play(v.start, v.end)}
                    >
                      {clipWidth(v.start, v.end) >= 38 && <span>{v.text}</span>}
                    </button>
                  )),
              )}
            </div>
            <div className="edit-lane motion-rail" aria-label="动作时间线" onClick={seekLane}>
              {shown.flatMap((page) => {
                const track = [...(course.slides[index.get(page.id)!].motionTrack ?? [])].sort(
                  (a, b) => a.startMs - b.startMs,
                );
                return track.map((cue) => {
                  const m = motions.get(cue.motionId);
                  const at = page.start + cue.startMs;
                  const invalid =
                      at >= page.voiceEnd ||
                      snapMs(cue.startMs) > lastMotionFrameMs(page.voiceEnd - page.start),
                    display = invalid ? Math.max(page.start, page.end - 40) : at;
                  return (
                    <button
                      key={cue.id}
                      className={
                        'motion-event ' + (invalid ? 'invalid ' : '') + (picked === cue.id ? 'chosen' : '')
                      }
                      style={{ left: percent(display - origin) }}
                      title={(m?.name ?? '缺失动作') + ' · ' + timecode(at) + (invalid ? ' · 超出口播' : '')}
                      onClick={(e) => {
                        e.stopPropagation();
                        setPicked(cue.id);
                        t.seek(display);
                      }}
                      onPointerDown={(e) =>
                        drag(e, {
                          kind: 'cue',
                          id: cue.id,
                          page: page.id,
                          offset: point(e.clientX) - display,
                        })
                      }
                    >
                      <span>{m?.name ?? '缺失动作'}</span>
                    </button>
                  );
                });
              })}
            </div>
            {preview && (
              <div
                className={'drop-position' + (preview.error ? ' invalid' : preview.anchor ? ' snapped' : '')}
                style={{ left: percent(preview.at - origin) }}
              >
                <span style={{ transform: preview.at > (start + end) / 2 ? 'translateX(-100%)' : undefined }}>
                  <b>{preview.error || preview.label + ' · ' + timecode(preview.at)}</b>
                </span>
              </div>
            )}
            <i
              className="edit-playhead"
              style={{ left: percent(Math.max(0, Math.min(length, t.time - origin))) }}
            />
          </div>
        </div>
      </div>
      <footer>
        <section className="course-motion-library" aria-label="课程可用动作">
          <div className="course-motion-heading">
            <strong>讲师动作库</strong>
            <small>
              {lib.length
                ? '拖到人物动作轨，或点击插入播放头位置'
                : '在「动作素材」中将动作加入动作库，再拖到这里。'}
            </small>
          </div>
          <div className="motion-palette">
            <Paged label="剪辑动作" rows={lib} size={6}>
              {(m) => (
                <button
                  key={m.id}
                  aria-label={m.name}
                  onPointerDown={(e) => drag(e, { kind: 'asset', id: m.id })}
                  onClick={() => place(m.id, t.time)}
                  title={m.name + ' · 点击插入播放头位置，或拖到动作轨'}
                >
                  {m.name}
                  <small>
                    {((course.assets.find((a) => a.id === m.assetId)?.info.durationMs ?? 0) / 1000).toFixed(
                      2,
                    )}{' '}
                    秒
                  </small>
                </button>
              )}
            </Paged>
          </div>
        </section>
        {selected && (
          <div className="track-tools" key={selected.id}>
            <strong>{course.speaker.motions.find((m) => m.id === selected.motionId)?.name}</strong>
            <FrameInput
              label="页内动作时刻（秒）"
              value={selected.startMs}
              min={0}
              max={lastMotionFrameMs(p.voiceEnd - p.start)}
              onCommit={(ms) => place(selected.motionId, p.start + ms, p.id, selected.id)}
            />
            <FrameInput
              label="全课动作时刻（秒）"
              value={p.start + selected.startMs}
              min={0}
              max={Math.max(0, pages.at(-1)!.voiceEnd - 1)}
              onCommit={(ms) => place(selected.motionId, ms, p.id, selected.id)}
            />
            <small>素材关键帧 {((selected.anchorMs ?? 0) / 1000).toFixed(2)} 秒</small>
            <button title="删除选中动作 Delete" onClick={removeCue}>
              移除动作
            </button>
          </div>
        )}
        <small role="status">
          {t.error ||
            notice ||
            (activeVoice?.estimated
              ? activeVoice.assetId
                ? '整段原声播放 · 句界按稿件估算'
                : '此句尚无音频 · 按讲稿估时静音预演'
              : '拖动片段排序 · Ctrl + 滚轮缩放 · 方向键逐帧 · Alt + 方向键微调动作')}
        </small>
      </footer>
    </section>
  );
}
