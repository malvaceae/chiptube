import { useState } from "react";
import type { useWebMidi } from "@/hooks/use-web-midi";
import { useLocale } from "@/hooks/use-preferences";
import { Icon } from "@/components/ui/icon";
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
  async function connect() {
    if (waiting) return;
    setWaiting(true);
    try {
      await midi.connect();
    } finally {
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
            type="button"
            className="minor"
            onClick={() => {
              onStop();
              midi.disconnect();
            }}
          >
            {t(locale, "disconnectMidi")}
          </button>
        </>
      ) : (
        <button type="button" className="primary" disabled={waiting} onClick={() => void connect()}>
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
        disabled={!canRecord && !recording}
        onClick={onRecord}
      >
        <Icon name={recording ? "stop" : "record"} />
        {t(locale, recording ? "studioStopRecording" : "studioRecord")}
      </button>
      <p>{t(locale, "studioRecordingHelp")}</p>
      {back}
    </>
  );
}
