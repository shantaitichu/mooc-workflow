import { PagedSelect } from './Pagination';
import { useEffect, useState } from 'react';
import { api } from './api';
import type { Course } from '../shared/types';
export function SpeakerLibrary({
  course,
  disabled,
  loaded,
  error,
}: {
  course: Course;
  disabled: boolean;
  loaded: (course: Course) => void;
  error: (message: string) => void;
}) {
  const [items, setItems] = useState<Array<{ id: string; name: string }>>([]);
  const [selected, setSelected] = useState('');
  useEffect(() => {
    void api
      .speakerLibrary()
      .then(setItems)
      .catch((e) => error(e.message));
  }, [course.id, course.speaker.id]);
  const saved = items.find(item => item.id === course.speaker.id);
  return (
    <div className="speaker-library">
      <h3>跨课程讲师库</h3>
      <p className="subtle-note">
        {saved
          ? '正在使用「' + saved.name + '」。已入库动作会自动同步到使用这份档案的其他课程。'
          : '先保存一份讲师档案，再到其他课程选择这份档案并点击「使用档案」，即可共享动作。'}
      </p>
      <div className="two-fields">
        <PagedSelect name="讲师库" value={selected} onChange={(e) => setSelected(e.target.value)}>
          <option value="">选择已保存讲师</option>
          {items.map((i) => (
            <option value={i.id} key={i.id}>
              {i.name}
            </option>
          ))}
        </PagedSelect>
        <button
          className="button"
          disabled={disabled || !selected}
          onClick={() => {
            void api
              .loadSpeaker(course.id, selected)
              .then(loaded)
              .catch((e) => error(e.message));
          }}
        >
          使用档案
        </button>
      </div>
      <button
        className="text-button"
        disabled={disabled}
        onClick={() => {
          void api
            .saveSpeaker(course.id)
            .then(() => api.speakerLibrary())
            .then((list) => {
              setItems(list);
              error('讲师档案已保存，后续入库的动作会自动共享。');
            })
            .catch((e) => error(e.message));
        }}
      >
        {saved ? '更新讲师档案' : '将当前讲师保存到素材库'}
      </button>
      <p className="subtle-note">仅当前账号可见。{disabled && '请先保存当前工程并等待操作结束。'}</p>
    </div>
  );
}
