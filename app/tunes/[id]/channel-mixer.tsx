import { useState } from "react";
import { ChannelButtons } from "@/components/playback/controls";
import { Dialog } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { getTrackColor } from "@/components/ui/track-color";
import { useLocale } from "@/components/shell/preferences";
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

  const strip = ({ channel, label, isDrum, instrumentName }: ChannelMeta, expanded: boolean) => {
    const color = getTrackColor(isDrum ? 2 : channel);
    const silent = solo === null ? muted.has(channel) : solo !== channel;
    return (
      <div key={channel} className="channel" title={label}>
        <span
          aria-hidden="true"
          style={{ backgroundColor: color }}
          className="size-[7px] shrink-0 rounded-[2px]"
        />
        {expanded && <span className="font-mono text-xs text-text-muted">{label}</span>}
        <span className={silent ? "text-text-muted line-through" : ""}>{instrumentName}</span>
        <ChannelButtons
          locale={locale}
          name={`${label} ${instrumentName}`}
          muted={muted.has(channel)}
          solo={solo === channel}
          onMute={() => onMute(channel)}
          onSolo={() => onSolo(channel)}
        />
      </div>
    );
  };
  return (
    <div className="mixbar">
      <button
        type="button"
        className="mixer-trigger"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
      >
        <Icon name="mixer" size={17} />
        {t(locale, "mixer")}
        <span className="font-mono text-text-muted">{channels.length}</span>
      </button>
      <div className="channel-list">{channels.map((item) => strip(item, false))}</div>
      {open && (
        <Dialog
          title={t(locale, "mixer")}
          closeLabel={t(locale, "close")}
          onDismiss={() => setOpen(false)}
        >
          <div className="grid gap-2">
            {channels.map((item) => strip(item, true))}
            {solo !== null && (
              <button type="button" className="button" onClick={clearSolo}>
                {t(locale, "clearSolo")}
              </button>
            )}
          </div>
        </Dialog>
      )}
    </div>
  );
}
