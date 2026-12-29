import { useRef, useState } from "react";
import { useLocale } from "@/hooks/use-preferences";
import { formatPosition, parsePosition } from "@/lib/format";
import { t } from "@/lib/i18n";
import type { StudioEdit } from "@/lib/studio/editor";
import type { measureAt } from "@/lib/studio/grid";
import { getTotalTicks, type StudioProject } from "@/lib/studio/project";

interface MetricInputProps {
  id: string;
  label: string;
  value: number;
  min?: number;
  max: number;
  kind: "bar" | "beat" | "tempo" | "time";
  onCommit: (value: number) => void;
  endGroup?: () => void;
}

function MetricInput({
  id,
  label,
  kind,
  min = 1,
  max,
  value,
  onCommit,
  endGroup,
}: MetricInputProps) {
  const locale = useLocale();
  const [draft, setDraft] = useState<string | null>(null);
  const drag = useRef<{ pointer: number; y: number; initial: number } | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const clock = kind === "time";
  const tempo = kind === "tempo";
  const text =
    draft ??
    (clock ? formatPosition(value) : String(preview ?? (tempo ? Number(value.toFixed(3)) : value)));
  const digits = Math.max(clock ? 9 : tempo ? 3 : kind === "bar" ? 2 : 1, text.length);
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  const commit = (field: HTMLInputElement) => {
    if (draft === null) return value;
    const next = clock ? parsePosition(draft) : field.valueAsNumber;
    setDraft(null);
    if (
      next === null ||
      !Number.isFinite(next) ||
      next < min ||
      next > max + (clock ? 0.0005 : 0) ||
      (!clock && !tempo && !Number.isSafeInteger(next))
    ) {
      if (clock) field.setCustomValidity(t(locale, "invalidPosition"));
      field.reportValidity();
      field.setCustomValidity("");
      return value;
    }
    const valid = clamp(next);
    onCommit(valid);
    return valid;
  };
  const cancelDrag = () => {
    drag.current = null;
    setPreview(null);
  };
  const input = (
    <input
      className={(clock && digits > 10) || (tempo && digits > 6) ? "mono long" : "mono"}
      type={clock ? "text" : "number"}
      id={id}
      autoComplete="off"
      inputMode={clock || tempo ? "decimal" : "numeric"}
      aria-label={label}
      spellCheck={false}
      min={clock ? undefined : min}
      max={clock ? undefined : max}
      step={clock ? undefined : tempo ? "any" : 1}
      required
      value={text}
      style={kind === "beat" && digits === 1 ? undefined : { width: digits + 0.25 + "ch" }}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={(event) => {
        cancelDrag();
        commit(event.currentTarget);
        endGroup?.();
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
        const field = event.currentTarget;
        if (event.key === "Enter") {
          event.preventDefault();
          if (draft === null && (clock || id === "beat" || id === "measure")) onCommit(value);
          field.blur();
        } else if (event.key === "Escape") {
          event.preventDefault();
          cancelDrag();
          setDraft(null);
          field.select();
        } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          event.preventDefault();
          const parsed =
            draft === null ? value : clock ? parsePosition(draft) : field.valueAsNumber;
          const next = clamp(
            (parsed !== null && Number.isFinite(parsed) ? parsed : value) +
              (event.key === "ArrowUp" ? 1 : -1),
          );
          setDraft(null);
          onCommit(clock || tempo ? next : Math.round(next));
        }
      }}
    />
  );
  if (!tempo) return input;
  return (
    <label
      htmlFor={id}
      className={preview === null ? "tempoField" : "tempoField adjusting"}
      title={t(locale, "tempoHint")}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        const field = event.currentTarget.control;
        if (!(field instanceof HTMLInputElement)) return;
        if (event.target !== field) {
          event.preventDefault();
          field.focus({ preventScroll: true });
        }
        drag.current = { pointer: event.pointerId, y: event.clientY, initial: commit(field) };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const state = drag.current;
        if (state?.pointer !== event.pointerId) return;
        const delta = Math.trunc((state.y - event.clientY) / 4);
        if (!delta && preview === null) return;
        event.preventDefault();
        setPreview(clamp(Number((state.initial + delta).toFixed(6))));
      }}
      onPointerUp={(event) => {
        const state = drag.current;
        if (state?.pointer !== event.pointerId) return;
        if (preview !== null && preview !== state.initial) {
          onCommit(preview);
          endGroup?.();
        }
        cancelDrag();
      }}
      onLostPointerCapture={cancelDrag}
    >
      {input}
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
      <label htmlFor="stamp" className="clockField" title={t(locale, "positionLabel")}>
        <MetricInput
          id="stamp"
          label={t(locale, "positionLabel")}
          kind="time"
          value={seconds}
          min={0}
          max={duration}
          onCommit={seekSeconds}
        />
      </label>
      <div className="numbers">
        <div className="where">
          <label htmlFor="measure">
            <MetricInput
              id="measure"
              kind="bar"
              label={t(locale, "currentBar")}
              max={project.bars}
              value={position.bar + 1}
              onCommit={(bar) => seekTick(position.tickAtBar(bar - 1))}
            />
            {t(locale, "metricBar")}
          </label>
          <label htmlFor="beat">
            <MetricInput
              id="beat"
              kind="beat"
              label={t(locale, "currentBeat")}
              max={position.beats}
              value={position.beat + 1}
              onCommit={(beat) => seekTick(position.tickAtBeat(beat - 1))}
            />
            {t(locale, "metricBeat")}
          </label>
        </div>
        <MetricInput
          id="bpm"
          kind="tempo"
          min={60000000 / 0xffffff}
          max={60000000}
          label={t(locale, "initialTempo")}
          value={project.bpm}
          onCommit={(bpm) => commitEdit({ type: "project", patch: { bpm } }, "bpm")}
          endGroup={endGroup}
        />
        <span className="meter mono" title={t(locale, "meter")}>
          <span className="sr">{t(locale, "meter")}</span>
          {position.meter}
        </span>
        <label htmlFor="bars" className="totalField" title={t(locale, "totalBars")}>
          {t(locale, "totalPrefix")}
          <MetricInput
            id="bars"
            kind="bar"
            label={t(locale, "totalBars")}
            value={project.bars}
            max={Number.MAX_SAFE_INTEGER}
            onCommit={(bars) => {
              if (Number.isSafeInteger(getTotalTicks({ ...project, bars })))
                commitEdit({ type: "project", patch: { bars } }, "bars");
            }}
            endGroup={endGroup}
          />
          {t(locale, "barUnit")}
        </label>
      </div>
    </div>
  );
}
