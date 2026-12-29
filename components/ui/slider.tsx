import type { CSSProperties } from "react";

interface SliderProps {
  label: string;
  value: number;
  min?: number;
  max: number;
  step?: number;
  valueText?: string;
  disabled?: boolean;
  onChange: (value: number) => void;
  onCommit?: () => void;
}

export function Slider({
  label,
  value,
  min = 0,
  max,
  step = 1,
  valueText,
  disabled,
  onChange,
  onCommit,
}: SliderProps) {
  const level = Math.max(min, Math.min(value, max));
  const percent = max > min ? (100 * (level - min)) / (max - min) : 0;
  return (
    <input
      type="range"
      min={min}
      max={max}
      value={level}
      step={step}
      style={{ "--at": percent + "%" } as CSSProperties}
      aria-label={label}
      aria-valuetext={valueText}
      disabled={disabled}
      onChange={(event) => onChange(event.currentTarget.valueAsNumber)}
      onPointerUp={onCommit}
      onPointerCancel={onCommit}
      onBlur={onCommit}
    />
  );
}
