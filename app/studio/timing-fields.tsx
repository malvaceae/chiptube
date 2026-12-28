import { useRef, useState } from "react";
import { useLocale } from "@/components/shell/preferences";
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
  const drag = useRef<{ pointer: number; y: number; initial: number; adjusting: boolean } | null>(
    null,
  );
  const clock = kind === "time";
  const tempo = kind === "tempo";
  const text =
    draft ?? (clock ? formatPosition(value) : String(tempo ? Number(value.toFixed(3)) : value));
  const digits = Math.max(clock ? 9 : tempo ? 3 : kind === "bar" ? 2 : 1, text.length);
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  const commit = (field: HTMLInputElement) => {
    if (draft === null) return;
    const next = clock ? parsePosition(draft) : field.valueAsNumber;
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
    } else {
      onCommit(clamp(next));
    }
    setDraft(null);
  };
  const finish = () => {
    drag.current = null;
    endGroup?.();
  };
  return (
    <input
      id={id}
      type={clock ? "text" : "number"}
      inputMode={clock || tempo ? "decimal" : "numeric"}
      autoComplete="off"
      spellCheck={false}
      aria-label={label}
      required
      min={clock ? undefined : min}
      max={clock ? undefined : max}
      step={clock ? undefined : tempo ? "any" : 1}
      className={`metric-input metric-${kind}`}
      data-long={digits > (clock ? 10 : 6)}
      value={text}
      style={{ width: `${digits + 0.25}ch` }}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={(event) => {
        commit(event.currentTarget);
        finish();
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
      onPointerDown={(event) => {
        if (!tempo || event.button !== 0) return;
        drag.current = {
          pointer: event.pointerId,
          y: event.clientY,
          initial: value,
          adjusting: false,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const state = drag.current;
        if (!state || state.pointer !== event.pointerId) return;
        const delta = Math.round((state.y - event.clientY) / 3);
        if (!state.adjusting && Math.abs(delta) < 1) return;
        state.adjusting = true;
        setDraft(null);
        onCommit(clamp(state.initial + delta));
      }}
      onLostPointerCapture={finish}
    />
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
      <label className="time-field" htmlFor="position">
        <MetricInput
          id="position"
          label={t(locale, "positionLabel")}
          kind="time"
          value={seconds}
          min={0}
          max={duration}
          onCommit={seekSeconds}
        />
      </label>
      <div className="measure-fields">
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
            <span>{t(locale, "metricBar")}</span>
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
            <span>{t(locale, "metricBeat")}</span>
          </label>
        </div>
        <label htmlFor="tempo" title={t(locale, "tempoHint")}>
          <MetricInput
            id="tempo"
            kind="tempo"
            label={t(locale, "initialTempo")}
            min={60000000 / 0xffffff}
            max={60000000}
            value={project.bpm}
            onCommit={(bpm) => commitEdit({ type: "project", patch: { bpm } }, "bpm")}
            endGroup={endGroup}
          />
          <span>BPM</span>
        </label>
        <span className="meter">
          <span className="sr-only">{t(locale, "meter")}</span>
          {position.meter}
        </span>
        <label htmlFor="total-bars">
          <span className="bar-prefix">{t(locale, "totalPrefix")}</span>
          <MetricInput
            id="total-bars"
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
          <span>{t(locale, "barUnit")}</span>
        </label>
      </div>
    </div>
  );
}
