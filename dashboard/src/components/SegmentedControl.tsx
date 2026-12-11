import { useRef, type KeyboardEvent } from 'react';
import { segmentKeyTarget } from '../lib/segmented';

export interface Segment {
  value: string;
  label: string;
}

interface Props {
  label: string;
  segments: Segment[];
  value: string;
  onChange: (value: string) => void;
}

/**
 * iOS-style segmented control with radiogroup semantics: one tab stop (roving tabindex),
 * arrow keys move the selection, Home/End jump to the ends.
 */
export function SegmentedControl({ label, segments, value, onChange }: Props) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const selected = Math.max(
    0,
    segments.findIndex((s) => s.value === value),
  );

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const target = segmentKeyTarget(e.key, i, segments.length);
    if (target === null) return;
    e.preventDefault();
    onChange(segments[target].value);
    refs.current[target]?.focus();
  };

  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {segments.map((s, i) => {
        const checked = i === selected;
        return (
          <button
            key={s.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            className="segment"
            onClick={() => onChange(s.value)}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            {s.label}
          </button>
        );
      })}
    </div>
  );
}
