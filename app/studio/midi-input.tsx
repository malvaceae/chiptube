import type { useWebMidi } from "@/hooks/use-web-midi";
import { useLocale } from "@/hooks/use-preferences";
import { Icon } from "@/components/ui/icon";
import { t } from "@/lib/i18n";
export function MidiInput({
  midi,
  canRecord,
  recording,
  quantize,
  onQuantize,
  onRecord,
  onStop,
}: {
  midi: ReturnType<typeof useWebMidi>;
  canRecord: boolean;
  recording: boolean;
  quantize: boolean;
  onQuantize: (value: boolean) => void;
  onRecord: () => void;
  onStop: () => void;
}) {
  const locale = useLocale();
  if (!midi.supported)
    return <p>{t(locale, midi.supported === null ? "checkingWebMidi" : "webMidiUnsupported")}</p>;
  return (
    <div className="stack">
      {midi.connected && (
        <div className="info">
          <strong>{t(locale, "midiConnected")}</strong>
          <p>
            {midi.devices.length
              ? midi.devices.map((device) => device.name).join(", ")
              : t(locale, "noMidiDevice")}
          </p>
        </div>
      )}
      <button
        className="minor"
        type="button"
        onClick={() => {
          if (midi.connected) {
            onStop();
            midi.disconnect();
          } else void midi.connect();
        }}
      >
        <Icon name="waves" />
        {t(locale, midi.connected ? "disconnectMidi" : "connectWebMidi")}
      </button>
      {midi.error && <p role="alert">{t(locale, "midiInputFailed")}</p>}
      <div>
        <label className="line">
          <input
            type="checkbox"
            checked={quantize}
            onChange={(e) => {
              onStop();
              onQuantize(e.currentTarget.checked);
            }}
          />
          {t(locale, "studioQuantize")}
        </label>
      </div>
      <button
        className="minor rec"
        type="button"
        disabled={!canRecord && !recording}
        onClick={onRecord}
      >
        <Icon name={recording ? "stop" : "record"} />
        {t(locale, recording ? "studioStopRecording" : "studioRecord")}
      </button>
    </div>
  );
}
