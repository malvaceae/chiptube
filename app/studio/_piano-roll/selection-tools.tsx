import { useState, type KeyboardEvent } from "react";
import { useLocale } from "@/hooks/use-preferences";
import { t, type Locale, type MessageKey } from "@/lib/i18n";
import type { NoteShift } from "@/lib/studio/selection";
import { toolTrigger, type OpenTool } from "../tool-panel";

export type NoteCommand = "copy" | "paste" | "duplicate" | "delete" | NoteShift;
export type RunCommand = (command: NoteCommand) => MessageKey | null;

function editLabel(locale: Locale, count: number) {
  return t(locale, count === 0 ? "selectHint" : count === 1 ? "editOne" : "editSelection").replace(
    "{n}",
    String(count),
  );
}

export function SelectionBar({
  count,
  feedback,
  selecting,
  openTool,
  onClear,
  onDone,
}: {
  count: number;
  feedback?: string;
  selecting: boolean;
  openTool: OpenTool;
  onClear: () => void;
  onDone: () => void;
}) {
  const locale = useLocale();
  return (
    <div className="footline line selectionBar" data-selecting={selecting}>
      <button
        type="button"
        className="chip"
        aria-label={editLabel(locale, count)}
        disabled={!count}
        {...toolTrigger("selection", openTool)}
      >
        <span aria-live="polite" className={feedback ? "noteFeedback" : undefined}>
          {editLabel(locale, count)}
          {feedback && " · " + feedback}
        </span>
      </button>
      <button type="button" disabled={!count} onClick={onClear}>
        {t(locale, "clearNotes")}
      </button>
      {selecting && (
        <button type="button" className="chip" onClick={onDone}>
          {t(locale, "done")}
        </button>
      )}
    </div>
  );
}

export function CopyButtons({ run }: { run: RunCommand }) {
  const locale = useLocale();
  return (
    <div className="line copyNotes">
      <button type="button" className="chip" onClick={() => run("copy")}>
        {t(locale, "studioCopy")}
      </button>
      <button type="button" className="chip" onClick={() => run("duplicate")}>
        {t(locale, "studioDuplicate")}
      </button>
    </div>
  );
}

export function SelectionTools({
  count,
  drums,
  run,
}: {
  count: number;
  drums: boolean;
  run: RunCommand;
}) {
  const locale = useLocale();
  function guardEnter(event: KeyboardEvent<HTMLInputElement>) {
    if (
      event.key === "Enter" &&
      (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.repeat)
    )
      event.preventDefault();
  }
  const [error, setError] = useState<MessageKey | null>(null);
  return (
    <form
      className="selectionTools"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const fields = new FormData(form);
        function number(key: string) {
          const raw = String(fields.get(key))
            .trim()
            .replace(/[０-９]/g, (d) => String(d.charCodeAt(0) - "０".charCodeAt(0)))
            .replace(/^－/, "-");
          return /^[+-]?\d+$/.test(raw) ? Number(raw) : NaN;
        }
        const ticks = number("ticks"),
          pitch = number("pitch");
        const result = run({
          ticks,
          pitch,
          velocity: fields.get("velocity") === "" ? undefined : number("velocity"),
        });
        setError(result);
        if (result)
          form
            .querySelector<HTMLInputElement>(
              result === "shiftPitchError" || !Number.isSafeInteger(pitch)
                ? "[name=pitch]"
                : result === "shiftTimeError" || !Number.isSafeInteger(ticks)
                  ? "[name=ticks]"
                  : "[name=velocity]",
            )
            ?.focus();
      }}
    >
      <strong>{editLabel(locale, count)}</strong>
      <CopyButtons run={run} />
      <p>{t(locale, "selectionInfo")}</p>
      <label>
        {t(locale, "moveTicks")}
        <span className="fieldFrame mono">
          <input onKeyDown={guardEnter} name="ticks" defaultValue="0" autoComplete="off" />
        </span>
      </label>
      <label>
        {t(locale, drums ? "moveDrums" : "transposeNotes")}
        <span className="fieldFrame mono">
          <input onKeyDown={guardEnter} name="pitch" defaultValue="0" autoComplete="off" />
        </span>
      </label>
      <label>
        {t(locale, "velocity")}
        <span className="fieldFrame mono">
          <input
            onKeyDown={guardEnter}
            name="velocity"
            inputMode="numeric"
            placeholder={t(locale, "keepVelocity")}
            autoComplete="off"
          />
        </span>
      </label>
      {error && <p role="alert">{t(locale, error)}</p>}
      <button className="primary" type="submit">
        {t(locale, "noteApply")}
      </button>
      <button type="button" className="remove" onClick={() => run("delete")}>
        {t(locale, "removeSelected").replace("{n}", String(count))}
      </button>
    </form>
  );
}
