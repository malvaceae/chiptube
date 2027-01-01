import { useLayoutEffect, useRef, useState } from "react";
import type { useWebMidi } from "@/hooks/use-web-midi";
import { useLocale } from "@/hooks/use-preferences";
import { Icon } from "@/components/ui/icon";
import { preventRepeatEnter } from "@/components/ui/panel-activation";
import { t } from "@/lib/i18n";

export function MidiInput({
  midi,
  recording,
  canRecord,
  quantize,
  onQuantize,
  onRecord,
  onStop,
  onClose,
}: {
  midi: ReturnType<typeof useWebMidi>;
  recording: boolean;
  canRecord: boolean;
  quantize: boolean;
  onQuantize: (enabled: boolean) => void;
  onRecord: () => void;
  onStop: () => void;
  onClose: () => void;
}) {
  const locale = useLocale();
  const [waiting, setWaiting] = useState(false);
  const waitingRef = useRef(false);
  const connectionButton = useRef<HTMLButtonElement>(null);
  const moveFocus = useRef(false);

  useLayoutEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    // 待機中に別の操作へ移っていたらフォーカスを引き戻さない。
    const active = document.activeElement;
    if (active === document.body || active === connectionButton.current) {
      connectionButton.current?.focus({ preventScroll: true });
    }
  }, [midi.connected]);

  async function connect() {
    if (waitingRef.current) return;
    waitingRef.current = true;
    setWaiting(true);
    moveFocus.current = document.activeElement === connectionButton.current;
    try {
      await midi.connect();
    } finally {
      waitingRef.current = false;
      setWaiting(false);
    }
  }
  const back = (
    <button type="button" className="minor" onClick={onClose}>
      {t(locale, "studioBackToEdit")}
    </button>
  );
  if (!midi.supported)
    return (
      <>
        <div className="info">
          <strong>{t(locale, "studioMidiStatus")}</strong>
          <p>{t(locale, midi.supported === null ? "checkingWebMidi" : "webMidiUnsupported")}</p>
        </div>
        {back}
      </>
    );
  const recordUnavailable = !canRecord && !recording;
  return (
    <>
      {midi.connected ? (
        <>
          <div className="info">
            <strong>{t(locale, midi.devices.length ? "midiConnected" : "studioMidiStatus")}</strong>
            <p>
              {midi.devices.length
                ? midi.devices.map((device) => device.name).join(", ")
                : t(locale, "noMidiDevice")}
            </p>
          </div>
          <button
            ref={connectionButton}
            type="button"
            className="minor"
            onKeyDown={preventRepeatEnter}
            onClick={() => {
              moveFocus.current = document.activeElement === connectionButton.current;
              onStop();
              midi.disconnect();
            }}
          >
            {t(locale, "disconnectMidi")}
          </button>
        </>
      ) : (
        <button
          ref={connectionButton}
          type="button"
          className="primary"
          aria-disabled={waiting || undefined}
          aria-busy={waiting || undefined}
          onKeyDown={preventRepeatEnter}
          onClick={() => void connect()}
        >
          <Icon name="waves" />
          {t(locale, waiting ? "checkingWebMidi" : "connectWebMidi")}
        </button>
      )}
      {midi.error && <p role="alert">{t(locale, "midiInputFailed")}</p>}
      <label className="radio">
        <input
          type="checkbox"
          checked={quantize}
          disabled={recording}
          onChange={(event) => onQuantize(event.currentTarget.checked)}
        />
        {t(locale, "studioQuantize")}
      </label>
      <button
        type="button"
        className="minor rec"
        aria-disabled={recordUnavailable || undefined}
        onKeyDown={preventRepeatEnter}
        onClick={recordUnavailable ? undefined : onRecord}
      >
        <Icon name={recording ? "stop" : "record"} />
        {t(locale, recording ? "studioStopRecording" : "studioRecord")}
      </button>
      <p>{t(locale, "studioRecordingHelp")}</p>
      {back}
    </>
  );
}
