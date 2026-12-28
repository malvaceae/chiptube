import { useState } from "react";
import { t, type Locale } from "@/lib/i18n";
import type { StudioEdit } from "@/lib/studio/editor";
import { getTotalTicks, type StudioGridDivision, type StudioProject } from "@/lib/studio/project";

function NumberField({
  label,
  unit,
  value,
  min,
  max,
  step = 1,
  onChange,
  onCommit,
}: {
  label: string;
  unit: string;
  value: number;
  min: number;
  max?: number;
  step?: number | "any";
  onChange: (value: number) => void;
  onCommit?: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <label className="field field-unit">
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        aria-label={label}
        value={draft ?? value}
        onChange={(event) => {
          const input = event.currentTarget;
          setDraft(input.value);
          if (input.validity.valid && Number.isFinite(input.valueAsNumber))
            onChange(input.valueAsNumber);
        }}
        onBlur={() => {
          setDraft(null);
          onCommit?.();
        }}
      />
      <span>{unit}</span>
    </label>
  );
}

export function TimingFields({
  locale,
  project,
  commitEdit,
  endGroup,
  noteDivision,
  setNoteDivision,
  noteVelocity,
  setNoteVelocity,
}: {
  locale: Locale;
  project: StudioProject;
  commitEdit: (edit: StudioEdit, group?: string) => void;
  endGroup: () => void;
  noteDivision: number;
  setNoteDivision: (division: number) => void;
  noteVelocity: number;
  setNoteVelocity: (velocity: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <NumberField
        label="BPM"
        unit="BPM"
        min={60000000 / 0xffffff}
        max={60000000}
        step="any"
        value={project.bpm}
        onCommit={endGroup}
        onChange={(bpm) => commitEdit({ type: "project", patch: { bpm } }, "bpm")}
      />
      <NumberField
        label={t(locale, "totalBars")}
        unit={t(locale, "barUnit")}
        min={1}
        value={project.bars}
        onCommit={endGroup}
        onChange={(bars) => {
          if (
            Number.isSafeInteger(bars) &&
            Number.isSafeInteger(getTotalTicks({ ...project, bars }))
          ) {
            commitEdit({ type: "project", patch: { bars } }, "bars");
          }
        }}
      />
      <label className="inline-flex items-center gap-2 text-xs text-text-muted">
        {t(locale, "grid")}
        <select
          className="field font-mono font-semibold"
          value={project.gridDivision}
          onChange={(event) =>
            commitEdit({
              type: "project",
              patch: { gridDivision: Number(event.currentTarget.value) as StudioGridDivision },
            })
          }
        >
          {[4, 8, 16].map((division) => (
            <option key={division} value={division}>
              1/{division}
            </option>
          ))}
        </select>
      </label>
      <label className="inline-flex items-center gap-2 text-xs text-text-muted">
        {t(locale, "noteLength")}
        <select
          className="field font-mono font-semibold"
          value={noteDivision}
          onChange={(event) => setNoteDivision(Number(event.currentTarget.value))}
        >
          {[16, 8, 4, 2].map((division) => (
            <option key={division} value={division}>
              1/{division}
            </option>
          ))}
        </select>
      </label>
      <NumberField
        label={t(locale, "velocity")}
        unit={t(locale, "velocity")}
        min={1}
        max={127}
        value={noteVelocity}
        onChange={setNoteVelocity}
      />
    </div>
  );
}
