import type { Ref } from "react";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { STUDIO_DRUM_ROWS, type StudioTrack } from "@/lib/studio/project";

const names = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
export function pitchLabel(pitch: number) {
  return names[pitch % 12] + String(Math.floor(pitch / 12) - 1);
}
export interface KeyRow {
  pitch: number;
  label: string;
  black: boolean;
}

export const MIN_OCTAVE = -5;
export const MAX_OCTAVE = 4;
const centerPitch = 72;

export function initialOctave(pitch: number) {
  const distance = pitch - centerPitch;
  if (Math.abs(distance) <= 12) return 0;
  return Math.max(MIN_OCTAVE, Math.min(MAX_OCTAVE, Math.round(distance / 12)));
}

export function keyRows(track: StudioTrack, octave: number): KeyRow[] {
  if (track.isDrum) {
    const keys = new Map(STUDIO_DRUM_ROWS.map(({ pitch, label }) => [pitch, label]));
    for (const { pitch } of track.notes) if (!keys.has(pitch)) keys.set(pitch, pitchLabel(pitch));
    return [...keys]
      .sort(([a], [b]) => b - a)
      .map(([pitch, label]) => ({ pitch, label, black: false }));
  }
  const high = Math.min(127, centerPitch + 12 + octave * 12);
  return Array.from({ length: 25 }, (_, i) => {
    const pitch = high - i;
    const label = pitchLabel(pitch);
    return { pitch, label, black: label.includes("♯") };
  });
}

export function Keyboard({
  ref,
  rows,
  current,
  drums,
  onFocus,
  onPreview,
}: {
  ref: Ref<HTMLFieldSetElement>;
  rows: KeyRow[];
  current: number;
  drums: boolean;
  onFocus: (index: number) => void;
  onPreview: (pitch: number) => void;
}) {
  const locale = useLocale();
  return (
    <fieldset
      className={drums ? "keys drums" : "keys"}
      ref={ref}
      aria-label={t(locale, "keyPreview")}
    >
      {rows.map(({ pitch, label, black }, index) => (
        <button
          type="button"
          key={pitch}
          className={"keyrow" + (black ? " black" : !drums && pitch % 12 === 0 ? " anchorKey" : "")}
          aria-label={label}
          title={label}
          tabIndex={current === index ? 0 : -1}
          onFocus={() => onFocus(index)}
          onClick={() => onPreview(pitch)}
          onKeyDown={(event) => {
            if (
              event.nativeEvent.isComposing ||
              event.altKey ||
              event.ctrlKey ||
              event.metaKey ||
              event.shiftKey
            )
              return;
            if (event.key === "ArrowUp" || event.key === "ArrowDown") {
              event.preventDefault();
              const el = event.currentTarget;
              const next =
                event.key === "ArrowUp" ? el.previousElementSibling : el.nextElementSibling;
              if (next instanceof HTMLElement) next.focus();
            }
          }}
        >
          <span>{black ? "" : label}</span>
        </button>
      ))}
    </fieldset>
  );
}
