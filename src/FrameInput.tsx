import { useEffect, useState } from 'react';
import { snapMs } from '../shared/motion-track';

export function FrameInput({
  label,
  value,
  min,
  max,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState(String(value / 1000));
  useEffect(() => setDraft(String(value / 1000)), [value]);
  function commit() {
    const parsed = Number(draft);
    const t =
      draft.trim() && Number.isFinite(parsed) ? Math.max(min, Math.min(max, snapMs(parsed * 1000))) : value;
    setDraft(String(value / 1000));
    if (t !== value) onCommit(t);
  }
  return (
    <label>
      {label}
      <input
        aria-label={label}
        type="number"
        min={min / 1000}
        max={max / 1000}
        step=".04"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
    </label>
  );
}
