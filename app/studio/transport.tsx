import type { ReactNode } from "react";
import { PlayButton } from "@/components/playback/controls";
import { Icon } from "@/components/ui/icon";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { toolTrigger, type OpenTool } from "./tool-panel";

interface TransportProps {
  status: { playing: boolean; starting: boolean };
  recording: boolean;
  loop: boolean;
  connected: boolean;
  children: ReactNode;
  onRewind: () => void;
  onToggle: () => void;
  onStopRecording: () => void;
  onLoop: () => void;
  openTool: OpenTool;
}

export function Transport({
  status,
  recording,
  loop,
  connected,
  children,
  onRewind,
  onToggle,
  onStopRecording,
  onLoop,
  openTool,
}: TransportProps) {
  const locale = useLocale();
  const rewind = t(locale, "beginning");
  const record = t(locale, recording ? "studioStopRecording" : "recordOptions");
  return (
    <div className="tools line">
      <div className="line pack">
        <span className="desktop">
          <button
            type="button"
            className="ib"
            title={rewind}
            aria-label={rewind}
            onClick={onRewind}
          >
            <Icon name="back" />
          </button>
        </span>
        <PlayButton status={status} size={20} className="ib primary" onClick={onToggle} />
        <button
          type="button"
          className="ib rec"
          title={record}
          aria-label={record}
          aria-pressed={recording}
          {...(recording ? { onClick: onStopRecording } : toolTrigger("midi", openTool))}
        >
          <Icon name={recording ? "stop" : "record"} size={15} />
        </button>
        <button
          type="button"
          className="ib"
          title={t(locale, "loop")}
          aria-label={t(locale, "loop")}
          aria-pressed={loop}
          onClick={onLoop}
        >
          <Icon name="loop" />
        </button>
      </div>
      {children}
      <div className="grow" />
      <button
        type="button"
        className="minor midiIn"
        title={connected ? t(locale, "midiConnected") : undefined}
        {...toolTrigger("midi", openTool)}
      >
        {t(locale, "midiInput")}
      </button>
      <button
        type="button"
        className="ib smProject"
        title={t(locale, "editOptions")}
        aria-label={t(locale, "editOptions")}
        {...toolTrigger("edit", openTool)}
      >
        <Icon name="mixer" />
      </button>
    </div>
  );
}
