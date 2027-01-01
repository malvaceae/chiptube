import { useContext, useEffect, useRef, useState, type PointerEvent } from "react";
import { Notify } from "@/components/ui/notifications";
import { useLocale } from "@/hooks/use-preferences";
import { formatBarUnit, formatBpm, formatPosition, parsePosition } from "@/lib/format";
import { t, type MessageKey } from "@/lib/i18n";
import type { StudioEdit } from "@/lib/studio/editor";
import { moveRuler, type measureAt } from "@/lib/studio/grid";
import { getTotalTicks, type StudioProject } from "@/lib/studio/project";
import { keepNumberOnWheel } from "./number-input";

const inputProblems = {
  stamp: "invalidPosition",
  measure: "invalidMeasure",
  beat: "invalidBeat",
  bpm: "invalidTempo",
  bars: "invalidTotalBars",
} as const;

interface FieldProps {
  id: keyof typeof inputProblems;
  label: MessageKey;
  value: number;
  min?: number;
  max: number;
  onCommit: (n: number) => void;
  onFinish?: () => void;
}

function Field({ id, label, value, min = 1, max, onCommit, onFinish }: FieldProps) {
  const locale = useLocale();
  const notify = useContext(Notify);
  const [draft, setDraft] = useState<string | null>(null);
  const dirty = useRef(false);
  const clock = id === "stamp";
  const tempo = id === "bpm";
  const text = draft ?? (clock ? formatPosition(value) : tempo ? formatBpm(value) : String(value));
  const width = Math.max(
    clock ? 9 : tempo ? 3 : id === "beat" || id === "bars" ? 1 : 2,
    text.length,
  );
  const long = clock ? width > 10 : tempo && width > 6;
  const clamp = (n: number) => Math.max(min, Math.min(max, n));

  function commit(field: HTMLInputElement, step = 0) {
    const number =
      !dirty.current && !tempo ? value : clock ? parsePosition(field.value) : field.valueAsNumber;
    dirty.current = false;
    setDraft(null);
    if (tempo && !step && number === Number(formatBpm(value))) return;
    if (
      number === null ||
      !Number.isFinite(number) ||
      number < min ||
      number > max + (clock ? 0.0005 : 0) ||
      (!clock && !tempo && !Number.isSafeInteger(number))
    ) {
      notify(inputProblems[id], max);
      return;
    }
    const next = step ? Number((number + step).toFixed(6)) : number;
    onCommit(id === "beat" || id === "measure" ? next : clamp(next));
  }

  const input = (
    <input
      id={id}
      className={long ? "mono long" : "mono"}
      type={clock ? "text" : "number"}
      onWheel={clock ? undefined : keepNumberOnWheel}
      inputMode={clock || tempo ? "decimal" : "numeric"}
      aria-label={t(locale, label)}
      min={clock ? undefined : min}
      max={clock || id === "bars" ? undefined : max}
      step={clock ? undefined : tempo ? "any" : 1}
      autoComplete="off"
      spellCheck={clock ? false : undefined}
      style={
        id === "beat" && width === 1
          ? undefined
          : { width: clock ? `calc(${width + 0.25} * max(1ch, 0.6em))` : width + 0.25 + "ch" }
      }
      value={text}
      // 選択中の数値をブラウザがドラッグし始めると、BPM調整がpointercancelで中断される。
      onDragStart={(event) => {
        if (tempo) event.preventDefault();
      }}
      onChange={(event) => {
        dirty.current = true;
        setDraft(event.currentTarget.value);
      }}
      onFocus={(event) => {
        if (!tempo) setDraft(event.currentTarget.value);
        event.currentTarget.select();
      }}
      onBlur={(event) => {
        if (dirty.current) commit(event.currentTarget);
        else setDraft(null);
        onFinish?.();
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === "Enter" || event.key === "Escape") {
          event.preventDefault();
          if (event.key === "Escape") dirty.current = false;
          event.currentTarget.blur();
        } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          event.preventDefault();
          commit(event.currentTarget, event.key === "ArrowUp" ? 1 : -1);
        }
      }}
    />
  );
  if (id !== "bars") return input;
  return (
    <>
      {input}
      <span data-plural={formatBarUnit(locale)}>{formatBarUnit(locale, Number(text))}</span>
    </>
  );
}

function Tempo({
  bpm,
  onCommit,
  onFinish,
}: {
  bpm: number;
  onCommit: (bpm: number) => void;
  onFinish: () => void;
}) {
  const locale = useLocale();
  const min = 60_000_000 / 0xffffff,
    max = 60_000_000;
  const drag = useRef<{ pointer: number; start: number; initial: number; next?: number } | null>(
    null,
  );
  const [preview, setPreview] = useState<number | null>(null);

  function cancel() {
    drag.current = null;
    setPreview(null);
  }
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && drag.current) cancel();
    };
    window.addEventListener("keydown", escape);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", escape);
      window.removeEventListener("blur", cancel);
    };
  }, []);
  const move = (event: PointerEvent<HTMLLabelElement>) => {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    const change = Math.trunc((current.start - event.clientY) / 4);
    if (!change && current.next === undefined) return;
    current.next = change
      ? Math.max(min, Math.min(max, Number((current.initial + change).toFixed(6))))
      : current.initial;
    setPreview(current.next);
    event.preventDefault();
  };

  return (
    <label
      htmlFor="bpm"
      className={preview === null ? "tempoField" : "tempoField adjusting"}
      title={t(locale, "tempoHint")}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        const field = event.currentTarget.querySelector("input")!;
        if (field === document.activeElement) field.blur();
        const initial = field.valueAsNumber;
        drag.current = {
          pointer: event.pointerId,
          start: event.clientY,
          initial: initial >= min && initial <= max ? initial : Number(formatBpm(bpm)),
        };
        (event.target as HTMLElement).setPointerCapture(event.pointerId);
      }}
      onPointerMove={move}
      onPointerUp={(event) => {
        const current = drag.current;
        if (!current || event.pointerId !== current.pointer) return;
        if (current.next !== undefined && current.next !== current.initial) {
          onCommit(current.next);
          onFinish();
        }
        cancel();
      }}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
    >
      <Field
        id="bpm"
        label="initialTempo"
        min={min}
        max={max}
        value={preview ?? bpm}
        onCommit={onCommit}
        onFinish={onFinish}
      />
      <span>BPM</span>
    </label>
  );
}

export function TimingFields({
  project,
  position,
  seconds,
  duration,
  seekTick,
  seekSeconds,
  commitEdit,
  endGroup,
}: {
  project: StudioProject;
  position: ReturnType<typeof measureAt>;
  seconds: number;
  duration: number;
  seekTick: (tick: number) => void;
  seekSeconds: (seconds: number) => void;
  commitEdit: (edit: StudioEdit, group?: string) => void;
  endGroup: () => void;
}) {
  const locale = useLocale();
  const notify = useContext(Notify);
  return (
    <div className="metrics">
      <div className="clockSlot">
        <div>
          <label htmlFor="stamp" className="clockField" title={t(locale, "studioTimeHint")}>
            <Field
              id="stamp"
              label="positionLabel"
              min={0}
              max={duration}
              value={seconds}
              onCommit={seekSeconds}
            />
          </label>
        </div>
      </div>
      <div className="numbers">
        <div className="where">
          <label htmlFor="measure">
            <Field
              id="measure"
              label="currentBar"
              value={position.bar + 1}
              max={project.bars}
              onCommit={(bar) => seekTick(position.tickAtBar(bar - 1))}
            />
            {t(locale, "metricBar")}
          </label>
          <label htmlFor="beat">
            <Field
              id="beat"
              label="currentBeat"
              value={position.beat + 1}
              max={position.beats}
              onCommit={(beat) =>
                seekTick(
                  beat < 1
                    ? moveRuler(project, position.tickAtBar(position.bar), -1, false)
                    : beat > position.beats
                      ? position.tickAtBar(position.bar + 1)
                      : position.tickAtBeat(beat - 1),
                )
              }
            />
            {t(locale, "metricBeat")}
          </label>
        </div>
        <Tempo
          bpm={project.bpm}
          onCommit={(bpm) => {
            if (bpm !== project.bpm) commitEdit({ type: "project", patch: { bpm } }, "bpm");
          }}
          onFinish={endGroup}
        />
        <span className="meter mono" title={t(locale, "studioMeter")}>
          <span className="sr">{t(locale, "studioMeter")}</span>
          {position.meter}
        </span>
        <label htmlFor="bars" className="totalField" title={t(locale, "studioLength")}>
          {t(locale, "totalPrefix")}
          <Field
            id="bars"
            label="totalBars"
            value={project.bars}
            max={Number.MAX_SAFE_INTEGER}
            onCommit={(bars) => {
              if (bars === project.bars) return;
              if (!Number.isSafeInteger(getTotalTicks({ ...project, bars }))) {
                notify("invalidTotalBars");
                return;
              }
              commitEdit({ type: "project", patch: { bars } }, "bars");
            }}
            onFinish={endGroup}
          />
        </label>
      </div>
    </div>
  );
}
