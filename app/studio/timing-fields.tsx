import { useEffect, useRef, useState, type PointerEvent } from "react";
import { useLocale } from "@/hooks/use-preferences";
import { formatPosition, parsePosition } from "@/lib/format";
import { t, type MessageKey } from "@/lib/i18n";
import type { StudioEdit } from "@/lib/studio/editor";
import { moveRuler, type measureAt } from "@/lib/studio/grid";
import { getTotalTicks, type StudioProject } from "@/lib/studio/project";

interface FieldProps {
  id: "stamp" | "measure" | "beat" | "bpm" | "bars";
  label: MessageKey;
  value: number;
  min?: number;
  max: number;
  onCommit: (n: number) => void;
  onFinish?: () => void;
}

function Field({ id, label, value, min = 1, max, onCommit, onFinish }: FieldProps) {
  const locale = useLocale();
  const [draft, setDraft] = useState<string | null>(null);
  const cancel = useRef(false);
  const clock = id === "stamp";
  const tempo = id === "bpm";
  const text =
    draft ??
    (clock ? formatPosition(value) : tempo ? String(Number(value.toFixed(6))) : String(value));
  const width = Math.max(clock ? 9 : tempo ? 3 : id === "beat" ? 1 : 2, text.length);
  const long = clock ? width > 10 : tempo && width > 6;
  const clamp = (n: number) => Math.max(min, Math.min(max, n));

  function commit(field: HTMLInputElement, step = 0) {
    const number = draft === null ? value : clock ? parsePosition(draft) : field.valueAsNumber;
    setDraft(null);
    if (
      number === null ||
      !Number.isFinite(number) ||
      number < min ||
      number > max + (clock ? 0.0005 : 0) ||
      (!clock && !tempo && !Number.isSafeInteger(number))
    ) {
      if (clock) field.setCustomValidity(t(locale, "invalidPosition"));
      field.reportValidity();
      field.setCustomValidity("");
      return;
    }
    const next = step ? Number((number + step).toFixed(6)) : number;
    onCommit(id === "beat" || id === "measure" ? next : clamp(next));
  }

  return (
    <input
      id={id}
      className={long ? "mono long" : "mono"}
      type={clock ? "text" : "number"}
      inputMode={clock || tempo ? "decimal" : "numeric"}
      aria-label={t(locale, label)}
      min={clock ? undefined : min}
      max={clock ? undefined : max}
      step={clock ? undefined : tempo ? "any" : 1}
      autoComplete="off"
      spellCheck={false}
      required
      style={id === "beat" && width === 1 ? undefined : { width: width + 0.25 + "ch" }}
      value={text}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={(event) => {
        if (!cancel.current && draft !== null) commit(event.currentTarget);
        cancel.current = false;
        setDraft(null);
        onFinish?.();
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === "Enter" || event.key === "Escape") {
          event.preventDefault();
          cancel.current = event.key === "Escape";
          event.currentTarget.blur();
        } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          event.preventDefault();
          commit(event.currentTarget, event.key === "ArrowUp" ? 1 : -1);
        }
      }}
    />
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
    current.next = Math.max(min, Math.min(max, Number((current.initial + change).toFixed(6))));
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
          initial: initial >= min && initial <= max ? initial : bpm,
        };
        (event.target as HTMLElement).setPointerCapture(event.pointerId);
      }}
      onPointerMove={move}
      onPointerUp={(event) => {
        const current = drag.current;
        if (!current || event.pointerId !== current.pointer) return;
        if (current.next !== undefined && current.next !== bpm) {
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
  return (
    <div className="metrics">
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
              if (
                bars !== project.bars &&
                Number.isSafeInteger(getTotalTicks({ ...project, bars }))
              )
                commitEdit({ type: "project", patch: { bars } }, "bars");
            }}
            onFinish={endGroup}
          />
          {t(locale, "barUnit")}
        </label>
      </div>
    </div>
  );
}
