import { useEffect, useState } from 'react';
import { dimensionOf, evaluate, isPlainNumber } from '../utils/expr';

const fmt = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? '' : String(Math.round(v * 1000) / 1000));

interface NumberFieldProps {
  label: string;
  value: number | null | undefined;
  onChange: (v: number | null) => void;
  placeholder?: string;
  suffix?: string;
  step?: number;
  nullable?: boolean;
  disabled?: boolean;
  title?: string;
}

/**
 * Text input that keeps what you're typing ("1.", "-") and only reports valid numbers. Takes math and units too:
 * "1.5 + 0.3", "18 in", "15 ft/s", "pi/2 rad" (see utils/expr); while you type one, the result shows on the right.
 */
export function NumberField({ label, value, onChange, placeholder, suffix, step = 0.1, nullable, disabled, title }: NumberFieldProps) {
  const [text, setText] = useState(fmt(value));
  const [focused, setFocused] = useState(false);
  const dim = dimensionOf(suffix);

  useEffect(() => {
    if (!focused) setText(fmt(value));
  }, [value, focused]);

  const commit = (raw: string) => {
    setText(raw);
    if (raw.trim() === '') {
      if (nullable) onChange(null);
      return;
    }
    const v = evaluate(raw, dim);
    if (v != null) onChange(v);
  };

  const typed = focused && text.trim() !== '' && !isPlainNumber(text);
  const result = typed ? evaluate(text, dim) : null;
  const tip = typed
    ? result != null
      ? `= ${fmt(result)}${suffix ? ` ${suffix}` : ''}`
      : `Not a number yet${suffix ? ` (any units must convert to ${suffix})` : ''}`
    : title;

  return (
    <label className="field" title={tip}>
      <span className="field-label">{label}</span>
      <span className={`input-wrap ${disabled ? 'disabled' : ''} ${typed && result == null ? 'invalid' : ''}`}>
        <input
          type="text"
          inputMode="decimal"
          value={text}
          placeholder={placeholder}
          disabled={disabled}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            setText(fmt(value));
          }}
          onChange={e => commit(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              const d = (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1);
              commit(fmt((value ?? 0) + d));
            } else if (e.key === 'Enter' || e.key === 'Escape') {
              (e.target as HTMLInputElement).blur();
            }
          }}
        />
        {typed && result != null ? <em className="result">= {fmt(result)}</em> : suffix && <em>{suffix}</em>}
      </span>
    </label>
  );
}

interface ToggleProps {
  checked: boolean;
  onChange: (v: boolean) => void;
  title?: string;
  disabled?: boolean;
}

export function Toggle({ checked, onChange, title, disabled }: ToggleProps) {
  return (
    <button type="button" role="switch" aria-checked={checked} title={title} aria-label={title} disabled={disabled}
      className={`toggle ${checked ? 'on' : ''}`} onClick={() => onChange(!checked)}>
      <span />
    </button>
  );
}

interface NoteFieldProps {
  label: string;
  value: string | null | undefined;
  onChange: (v: string | null) => void;
  placeholder?: string;
  title?: string;
}

/** A few lines of free text (a point's note). Keeps what you type; reports it trimmed, empty as null. */
export function NoteField({ label, value, onChange, placeholder, title }: NoteFieldProps) {
  const [text, setText] = useState(value ?? '');
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setText(value ?? '');
  }, [value, focused]);

  return (
    <label className="field" title={title}>
      <span className="field-label">{label}</span>
      <span className="input-wrap note-wrap">
        <textarea
          rows={2}
          value={text}
          placeholder={placeholder}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChange={e => {
            setText(e.target.value);
            const v = e.target.value.trim();
            onChange(v ? v : null);
          }}
          onKeyDown={e => {
            if (e.key === 'Escape') (e.target as HTMLTextAreaElement).blur();
          }}
        />
      </span>
    </label>
  );
}

interface SegmentedProps<T extends string> {
  value: T;
  options: { value: T; label: string; title?: string }[];
  onChange: (v: T) => void;
  label?: string;
}

/** A row of choices, one picked (the selected one is filled like an active button). */
export function Segmented<T extends string>({ value, options, onChange, label }: SegmentedProps<T>) {
  return (
    <div className="field">
      {label && <span className="field-label">{label}</span>}
      <div className="segmented" role="radiogroup" aria-label={label}>
        {options.map(o => (
          <button key={o.value} type="button" role="radio" aria-checked={o.value === value} title={o.title}
            className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)}>
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}
