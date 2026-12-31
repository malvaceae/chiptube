import { useId, useState, type ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { Slider } from "@/components/ui/slider";
import { panelActivation } from "@/components/ui/panel-activation";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { parseMidiValue } from "@/lib/studio/editor";
import type { StudioNote, StudioProject } from "@/lib/studio/project";
import {
  changeNoteDraft,
  noteDraft,
  resolveNoteInput,
  type NoteDraft,
  type NoteInput,
} from "@/lib/studio/note-input";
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
          <button type="button" className="chip" {...panelActivation} onClick={onSettings}>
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
  startTick: "noteStart",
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
  const [pending, setPending] = useState<NoteDraft | null>(null);
  const errorId = useId();
  const positionId = useId();
  const pitchId = useId();
  const draft = noteDraft(project, note, pending);
  // やり直しで同じ参照に戻っても、失効した入力を復活させない。
  if (pending && pending !== draft) setPending(pending.note === note ? draft : null);
  const { values, submitted } = draft;
  const pitch = parseMidiValue(String(values.pitch));
  const result = resolveNoteInput(project, note, values);
  const error = submitted && "field" in result ? result : null;
  const candidate = "field" in result ? null : result;
  const dirty =
    pending !== null &&
    (!candidate ||
      candidate.pitch !== note.pitch ||
      candidate.startTick !== note.startTick ||
      candidate.durationTicks !== note.durationTicks ||
      candidate.velocity !== note.velocity);

  function apply(change: NoteChange) {
    onEdit(change);
    setPending(null);
  }

  function input(field: keyof NoteInput, min: number, max?: number) {
    const problem = error?.field === field;
    const position =
      field === "startTick" || field === "bar" || field === "beat" || field === "offset";
    const description = [problem && errorId, position && positionId].filter(Boolean).join(" ");
    // 入力中に欄を動かさないよう、上限の桁数と増減ボタンを含む両端の余白を確保する。
    const limit = field === "durationTicks" ? Math.max(end, note.durationTicks) : max;
    return (
      <span
        className="fieldFrame mono"
        style={
          limit === undefined ? undefined : { minWidth: `calc(${String(limit).length}ch + 2em)` }
        }
      >
        <input
          id={field === "pitch" ? pitchId : undefined}
          type="number"
          onWheel={keepNumberOnWheel}
          inputMode="numeric"
          autoComplete="off"
          step={1}
          min={min}
          max={max}
          aria-label={t(locale, fieldLabels[field])}
          aria-invalid={problem}
          aria-describedby={description || undefined}
          // 数値を渡すとReactが「240.0」と240を同じ値とみなし、履歴を戻しても無効な表記が残る。
          value={String(values[field])}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) =>
            setPending(changeNoteDraft(project, draft, field, event.currentTarget.value))
          }
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.repeat)
            )
              event.preventDefault();
          }}
        />
      </span>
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
        <span className="grow">{t(locale, fieldLabels[field])}</span>
        {field === "pitch" && (
          <output className="mono" htmlFor={pitchId}>
            {pitch === null ? null : pitchLabel(pitch)}
          </output>
        )}
        <div className="line">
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
          setPending({ ...draft, submitted: true });
          return;
        }
        // 反映でボタンが無効になっても、Escで音名へ戻れるようにする。
        const form = event.currentTarget;
        if (form.querySelector('button[type="submit"]:focus')) form.focus({ preventScroll: true });
        apply(candidate);
      }}
    >
      {adjustment("pitch", "lowerPitch", "raisePitch", 0, 127, input("pitch", 0, 127))}
      <span className="sr" id={positionId}>
        {t(locale, "notePositionHelp")}
      </span>
      {adjustment(
        "startTick",
        "moveEarlier",
        "moveLater",
        0,
        end - Math.max(1, current.durationTicks),
        input("startTick", 0, end - 1),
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
