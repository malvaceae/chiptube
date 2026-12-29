import { Icon } from "@/components/ui/icon";
import { Slider } from "@/components/ui/slider";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import type { StudioNote } from "@/lib/studio/project";
import { toolTrigger, type OpenTool } from "../tool-panel";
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
            title={t(locale, "noteProperties")}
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

export function NoteTools({
  note,
  step,
  end,
  onEdit,
}: {
  note: StudioNote;
  step: number;
  end: number;
  onEdit: EditorProps["onEdit"];
}) {
  const locale = useLocale();
  return (
    <>
      {(
        [
          ["pitch", "notePitch", "lowerPitch", "raisePitch", 0, 127, 1],
          ["startTick", "noteStart", "moveEarlier", "moveLater", 0, end - note.durationTicks, step],
          ["durationTicks", "noteLength", "shorten", "lengthen", 1, end - note.startTick, step],
        ] as const
      ).map(([field, label, minus, plus, min, max, increment]) => {
        const value = note[field];
        const origin = field === "durationTicks" ? note.startTick : 0;
        const move = (direction: number) =>
          moveByCells(origin + value, increment, direction) - origin;
        return (
          <div className="line noteAdjustment" key={field}>
            <span className="grow">{t(locale, label)}</span>
            <button
              type="button"
              className="ib"
              aria-label={t(locale, minus)}
              disabled={value <= min}
              onClick={() => onEdit({ [field]: Math.max(min, move(-1)) })}
            >
              <Icon name="minus" size={15} />
            </button>
            <output className="mono">{field === "pitch" ? pitchLabel(value) : value}</output>
            <button
              type="button"
              className="ib"
              aria-label={t(locale, plus)}
              disabled={value >= max}
              onClick={() => onEdit({ [field]: Math.min(max, move(1)) })}
            >
              <Icon name="plus" size={15} />
            </button>
          </div>
        );
      })}
    </>
  );
}
