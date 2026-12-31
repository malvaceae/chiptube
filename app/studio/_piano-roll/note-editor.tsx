import { useId, useState, type ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { Slider } from "@/components/ui/slider";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import type { StudioNote, StudioProject } from "@/lib/studio/project";
import { noteInput, resolveNoteInput, type NoteInput } from "@/lib/studio/note-input";
import { keepNumberOnWheel } from "../number-input";
import { toolTrigger, type OpenTool } from "../tool-panel";
import { CopyButtons, type RunCommand } from "./selection-tools";
import { pitchLabel } from "./keyboard";
import { moveByCells } from "./ruler";

export type NoteChange = Partial<
  Pick<StudioNote, "pitch" | "startTick" | "durationTicks" | "velocity">
>;

interface EditorProps {
  note: StudioNote | null;
  onEdit: (patch: NoteChange, group?: string) => void;
  onRemove: (id: string) => void;
  onSettings: () => void;
  openTool: OpenTool;
  endGroup: () => void;
}

export function NoteEditor({
  note,
  onEdit,
  onRemove,
  onSettings,
  openTool,
  endGroup,
}: EditorProps) {
  const locale = useLocale();
  return (
    <div className="footline line">
      {note ? (
        <>
          <button
            type="button"
            className="mono"
            aria-label={t(locale, "noteProperties") + " " + pitchLabel(note.pitch)}
            title={t(locale, "dragOrTap")}
            {...toolTrigger("note", openTool)}
          >
            {pitchLabel(note.pitch)}
          </button>
          <Slider
            min={1}
            max={127}
            value={note.velocity}
            label={t(locale, "velocity")}
            onChange={(velocity) => onEdit({ velocity }, "velocity")}
            onCommit={endGroup}
          />
          <button type="button" className="remove" onClick={() => onRemove(note.id)}>
            {t(locale, "deleteNote")}
          </button>
        </>
      ) : (
        <>
          <span className="dim">{t(locale, "placeNote")}</span>
          <button type="button" className="chip" onClick={onSettings}>
            {t(locale, "soundLevels")}
          </button>
        </>
      )}
      <button type="button" className="guideBtn" {...toolTrigger("help", openTool)}>
        {t(locale, "howTo")}
      </button>
    </div>
  );
}

const fieldLabels = {
  pitch: "notePitch",
  bar: "metricBar",
  beat: "metricBeat",
  offset: "noteOffset",
  durationTicks: "noteDuration",
  velocity: "velocity",
} as const;

export function NoteTools({
  run,
  project,
  note,
  step,
  end,
  onEdit,
}: {
  run: RunCommand;
  project: StudioProject;
  note: StudioNote;
  step: number;
  end: number;
  onEdit: EditorProps["onEdit"];
}) {
  const locale = useLocale();
  const [draft, setDraft] = useState<Partial<Record<keyof NoteInput, string>>>({});
  const [submitted, setSubmitted] = useState(false);
  const errorId = useId();
  const values = noteInput(project, note);
  let dirty = false;
  for (const field of Object.keys(draft) as (keyof NoteInput)[]) {
    const value = draft[field];
    const number = value ? Number(value) : NaN;
    if (number !== values[field]) dirty = true;
    values[field] = number;
  }
  const result = resolveNoteInput(project, note, values);
  const error = submitted && "field" in result ? result : null;
  const candidate = "field" in result ? null : result;

  function apply(change: NoteChange) {
    onEdit(change);
    setDraft({});
    setSubmitted(false);
  }

  function input(field: keyof NoteInput, min: number, max?: number) {
    const problem = error?.field === field;
    return (
      <input
        className="mono"
        type="number"
        onWheel={keepNumberOnWheel}
        inputMode="numeric"
        autoComplete="off"
        step={1}
        min={min}
        max={max}
        aria-label={t(locale, fieldLabels[field])}
        aria-invalid={problem}
        aria-describedby={problem ? errorId : undefined}
        value={draft[field] ?? values[field]}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setDraft({ ...draft, [field]: event.currentTarget.value })}
      />
    );
  }

  function adjustment(
    field: "pitch" | "startTick" | "durationTicks" | "velocity",
    minus: "lowerPitch" | "moveEarlier" | "shorten" | "noteWeaker",
    plus: "raisePitch" | "moveLater" | "lengthen" | "noteStronger",
    min: number,
    max: number,
    content: ReactNode,
  ) {
    const value = (candidate ?? note)[field];
    const origin = field === "durationTicks" ? (candidate ?? note).startTick : 0;
    const increment = field === "durationTicks" || field === "startTick" ? step : 1;
    const move = (direction: number) => moveByCells(origin + value, increment, direction) - origin;
    return (
      <div className="line noteAdjustment">
        <span className="grow">
          {t(locale, field === "startTick" ? "noteStart" : fieldLabels[field])}
        </span>
        {field === "pitch" && <output className="mono">{pitchLabel(value)}</output>}
        <button
          type="button"
          className="ib"
          aria-label={t(locale, minus)}
          disabled={!candidate || value <= min}
          onClick={() => apply({ ...candidate, [field]: Math.max(min, move(-1)) })}
        >
          <Icon name="minus" size={15} />
        </button>
        {content}
        <button
          type="button"
          className="ib"
          aria-label={t(locale, plus)}
          disabled={!candidate || value >= max}
          onClick={() => apply({ ...candidate, [field]: Math.min(max, move(1)) })}
        >
          <Icon name="plus" size={15} />
        </button>
      </div>
    );
  }

  const current = candidate ?? note;
  return (
    <form
      className="noteFields"
      aria-label={t(locale, "noteProperties")}
      tabIndex={-1}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!dirty) return;
        if (!candidate) {
          setSubmitted(true);
          return;
        }
        // 反映でボタンが無効になっても、Escで音名へ戻れるようにする。
        const form = event.currentTarget;
        if (form.querySelector('button[type="submit"]:focus')) form.focus({ preventScroll: true });
        apply(candidate);
      }}
    >
      {adjustment("pitch", "lowerPitch", "raisePitch", 0, 127, input("pitch", 0, 127))}
      {adjustment(
        "startTick",
        "moveEarlier",
        "moveLater",
        0,
        end - Math.max(1, current.durationTicks),
        <output className="mono">{current.startTick} tick</output>,
      )}
      <div className="notePosition">
        <label>
          {t(locale, "metricBar")}
          {input("bar", 1, project.bars)}
        </label>
        <label>
          {t(locale, "metricBeat")}
          {input("beat", 1)}
        </label>
        <label>
          {t(locale, "noteOffset")}
          {input("offset", 0)}
        </label>
      </div>
      {adjustment(
        "durationTicks",
        "shorten",
        "lengthen",
        1,
        end - current.startTick,
        input("durationTicks", note.durationTicks === 0 ? 0 : 1),
      )}
      {adjustment("velocity", "noteWeaker", "noteStronger", 1, 127, input("velocity", 1, 127))}
      {error && (
        <p role="alert" id={errorId}>
          {t(locale, "noteRange")
            .replace("{field}", t(locale, fieldLabels[error.field]))
            .replace("{min}", String(error.min))
            .replace("{max}", String(error.max))}
        </p>
      )}
      <button type="submit" className="primary" disabled={!dirty}>
        {t(locale, "noteApply")}
      </button>
      <CopyButtons run={run} />
    </form>
  );
}
