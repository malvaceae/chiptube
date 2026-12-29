import { useState } from "react";
import { ChannelButtons } from "@/components/playback/controls";
import { Dialog } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { getTrackColor } from "@/components/ui/track-color";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";

export interface ChannelMeta {
  channel: number;
  label: string;
  isDrum: boolean;
  instrumentName: string;
}

interface ChannelMixerProps {
  channels: ChannelMeta[];
  muted: ReadonlySet<number>;
  solo: number | null;
  onMute: (channel: number) => void;
  onSolo: (channel: number) => void;
  clearSolo: () => void;
}

export function ChannelMixer({
  channels,
  muted,
  solo,
  onMute,
  onSolo,
  clearSolo,
}: ChannelMixerProps) {
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  if (!channels.length) return null;
  function strip({ channel, label, instrumentName, isDrum }: ChannelMeta, expanded = false) {
    const silent = solo === null ? muted.has(channel) : solo !== channel;
    return (
      <div className="channel line" key={channel} title={label + " " + instrumentName}>
        <i style={{ background: getTrackColor(isDrum ? 2 : channel) }} />
        <span className={silent ? "silent" : undefined}>
          {expanded ? label + " · " : ""}
          {instrumentName}
        </span>
        <ChannelButtons
          name={label + " " + instrumentName}
          muted={muted.has(channel)}
          solo={solo === channel}
          onMute={() => onMute(channel)}
          onSolo={() => onSolo(channel)}
        />
      </div>
    );
  }
  return (
    <>
      <div className="mixbar line">
        <button
          type="button"
          className="mixOpen"
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        >
          <Icon name="mixer" size={17} />
          {t(locale, "mixer")} <span className="mono">{channels.length}</span>
        </button>
        <div className="channels line">{channels.map((channel) => strip(channel))}</div>
      </div>
      {open && (
        <Dialog title={t(locale, "mixer")} onDismiss={() => setOpen(false)}>
          {solo !== null && (
            <button className="minor" type="button" onClick={clearSolo}>
              {t(locale, "clearSolo")}
            </button>
          )}
          <div className="menu mixerList">{channels.map((channel) => strip(channel, true))}</div>
        </Dialog>
      )}
    </>
  );
}
