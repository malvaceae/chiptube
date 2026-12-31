import { useState } from "react";
import { parseMidiValue } from "@/lib/studio/editor";

export function MidiValueInput({
  label,
  min,
  value,
  onChange,
  onFinish,
}: {
  label: string;
  min: 0 | 1;
  value: number;
  onChange: (value: number) => void;
  onFinish?: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const current = draft === null ? value : parseMidiValue(draft, min);
  return (
    <span className="fieldFrame mono">
      <input
        type="text"
        inputMode="numeric"
        role="spinbutton"
        aria-valuemin={min}
        aria-valuemax={127}
        aria-valuenow={current ?? value}
        aria-invalid={current === null}
        aria-label={label}
        autoComplete="off"
        value={draft ?? String(value)}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onPaste={(event) => {
          // 1行の入力欄では改行が取り除かれ、別々の数字が連結される。
          const text = event.clipboardData.getData("text");
          if (!/[\r\n]/.test(text)) return;
          event.preventDefault();
          const { value, selectionStart, selectionEnd } = event.currentTarget;
          const next = value.slice(0, selectionStart!) + text + value.slice(selectionEnd!);
          if (parseMidiValue(next, min) !== null) setDraft(next.trim());
        }}
        onBlur={(event) => {
          const next = parseMidiValue(event.currentTarget.value, min);
          if (next !== null) onChange(next);
          setDraft(null);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey)
            return;
          if (event.key === "Enter" || event.key === "Escape") {
            event.preventDefault();
            if (event.key === "Escape") event.currentTarget.value = String(value);
            event.currentTarget.blur();
            onFinish?.();
          } else if (!event.shiftKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
            event.preventDefault();
            if (current === null) return;
            const next = current + (event.key === "ArrowUp" ? 1 : -1);
            if (next >= min && next <= 127) setDraft(String(next));
          }
        }}
      />
    </span>
  );
}
