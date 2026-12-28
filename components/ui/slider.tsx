import type { CSSProperties } from "react";

interface SliderProps {
  label: string;
  value: number;
  min?: number;
  max: number;
  step?: number;
  valueText?: string;
  disabled?: boolean;
  className?: string;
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
  className = "",
  onChange,
  onCommit,
}: SliderProps) {
  const current = Math.min(max, Math.max(min, value));
  return (
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={current}
      disabled={disabled}
      aria-label={label}
      aria-valuetext={valueText}
      onChange={(event) => onChange(event.currentTarget.valueAsNumber)}
      onPointerUp={onCommit}
      onPointerCancel={onCommit}
      onBlur={onCommit}
      style={
        { "--fill": `${max > min ? ((current - min) * 100) / (max - min) : 0}%` } as CSSProperties
      }
      className={`slider ${className}`}
    />
  );
}
