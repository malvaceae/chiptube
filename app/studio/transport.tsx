import type { ReactNode } from "react";
import { PlayButton } from "@/components/playback/controls";
import { Icon } from "@/components/ui/icon";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import type { OpenTool } from "./tool-panel";
interface TransportProps {
  status: { playing: boolean; starting: boolean };
  recording: boolean;
  canRecord: boolean;
  loop: boolean;
  connected: boolean;
  children: ReactNode;
  onRewind: () => void;
  onToggle: () => void;
  onRecord: () => void;
  onLoop: () => void;
  openTool: OpenTool;
}
export function Transport({
  status,
  recording,
  canRecord,
  loop,
  connected,
  children,
  onRewind,
  onToggle,
  onRecord,
  onLoop,
  openTool,
}: TransportProps) {
  const locale = useLocale();
  const record = t(
    locale,
    recording ? "studioStopRecording" : canRecord ? "studioRecord" : "recordOptions",
  );
  return (
    <div className="tools line">
      <div className="line pack">
        <span className="desktop">
          <button
            type="button"
            className="ib"
            aria-label={t(locale, "beginning")}
            title={t(locale, "beginning")}
            onClick={onRewind}
          >
            <Icon name="back" />
          </button>
        </span>
        <PlayButton status={status} onClick={onToggle} size={20} />
        <button
          className="ib rec"
          type="button"
          title={record}
          aria-label={record}
          aria-pressed={recording}
          onClick={(e) => (recording || canRecord ? onRecord() : openTool("midi", e.currentTarget))}
        >
          <Icon name={recording ? "stop" : "record"} size={15} />
        </button>
        <button
          className="ib"
          type="button"
          aria-label={t(locale, "loop")}
          title={t(locale, "loop")}
          aria-pressed={loop}
          onClick={onLoop}
        >
          <Icon name="loop" />
        </button>
      </div>
      {children}
      <div className="grow" />
      <button
        className="minor midiIn"
        type="button"
        onClick={(e) => openTool("midi", e.currentTarget)}
      >
        {connected && <Icon name="check" />}
        {t(locale, "midiInput")}
      </button>
      <button
        className="ib smProject"
        type="button"
        aria-label={t(locale, "editOptions")}
        onClick={(e) => openTool("edit", e.currentTarget)}
      >
        <Icon name="mixer" />
      </button>
    </div>
  );
}
