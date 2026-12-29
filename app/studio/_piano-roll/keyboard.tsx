import { type Ref } from "react";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import type { StudioTrack } from "@/lib/studio/project";
import { STUDIO_DRUM_ROWS } from "@/lib/studio/project";

const names = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
export function pitchLabel(pitch: number) {
  return names[pitch % 12] + String(Math.floor(pitch / 12) - 1);
}
export interface KeyRow {
  pitch: number;
  label: string;
  black: boolean;
}
export function keyRows(track: StudioTrack, octave: number): KeyRow[] {
  if (track.isDrum) {
    const keys = new Map(STUDIO_DRUM_ROWS.map((row) => [row.pitch, row.label]));
    for (const { pitch } of track.notes) if (!keys.has(pitch)) keys.set(pitch, pitchLabel(pitch));
    return [...keys]
      .sort(([a], [b]) => b - a)
      .map(([pitch, label]) => ({ pitch, label, black: false }));
  }
  const high = Math.min(127, 84 + octave * 12);
  return Array.from({ length: 25 }, (_, i) => {
    const pitch = high - i,
      label = pitchLabel(pitch);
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
  onFocus: (i: number) => void;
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
          className={"keyrow" + (black ? " black" : !drums && pitch % 12 === 0 ? " anchorKey" : "")}
          key={pitch}
          aria-label={label}
          title={label}
          tabIndex={current === index ? 0 : -1}
          onFocus={() => onFocus(index)}
          onClick={() => onPreview(pitch)}
          onKeyDown={(e) => {
            if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.nativeEvent.isComposing)
              return;
            const next =
              e.key === "ArrowUp"
                ? index - 1
                : e.key === "ArrowDown"
                  ? index + 1
                  : e.key === "Home"
                    ? 0
                    : e.key === "End"
                      ? rows.length - 1
                      : null;
            if (next === null) return;
            e.preventDefault();
            const key = e.currentTarget.parentElement?.children[next];
            if (key instanceof HTMLElement) key.focus();
          }}
        >
          <span>{black ? "" : label}</span>
        </button>
      ))}
    </fieldset>
  );
}
