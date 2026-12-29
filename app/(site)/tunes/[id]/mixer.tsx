import { useMemo, useState, useSyncExternalStore, type CSSProperties } from "react";
import { ChannelButtons } from "@/components/playback/controls";
import { Dialog } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { getTrackColor } from "@/components/ui/track-color";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import type { PlaybackSession } from "@/lib/audio";
import { getGmInstrumentName, midiChannelIndex, type MidiSong } from "@/lib/midi";
import { channelPrograms } from "@/lib/midi/roll-window";

interface ChannelMixerProps {
  song: MidiSong;
  player: PlaybackSession;
  muted: ReadonlySet<number>;
  solos: ReadonlySet<number>;
  onMute: (channel: number) => void;
  onSolo: (channel: number) => void;
}

export function ChannelMixer({ song, player, muted, solos, onMute, onSolo }: ChannelMixerProps) {
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const programs = useMemo(() => channelPrograms(song), [song]);
  const time = useSyncExternalStore(
    player.subscribe,
    () => programs.lastChange(player.getSnapshot().currentTime),
    () => 0,
  );
  const channels = song.initialChannels;
  if (!channels.length) return null;
  const showPort = channels[channels.length - 1].port !== 0;
  function strip({ channel, port }: (typeof channels)[number], expanded = false) {
    const address = midiChannelIndex(channel, port);
    const { program, isDrum } = programs.at(address, time);
    const number =
      (showPort ? "P" + (port + 1) + " · " : "") + String(channel + 1).padStart(2, "0");
    const instrument = getGmInstrumentName(program, isDrum);
    const label = number + " " + instrument;
    const ink = { "--ink": getTrackColor(isDrum ? 2 : address) } as CSSProperties;
    const buttons = (
      <ChannelButtons
        name={label}
        muted={muted.has(address)}
        solo={solos.has(address)}
        onMute={() => onMute(address)}
        onSolo={() => onSolo(address)}
      />
    );
    if (expanded)
      return (
        <div className="strip" style={ink} key={address}>
          <div className="line">
            <div className="partBtn line" title={label}>
              <span className="id mono">{number}</span>
              <strong>{instrument}</strong>
            </div>
            {buttons}
          </div>
        </div>
      );
    return (
      <div className="channel line" style={ink} title={label} key={address}>
        <i />
        <span>{showPort ? label : instrument}</span>
        {buttons}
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
          <div className="dialogTracks">{channels.map((ch) => strip(ch, true))}</div>
          <p>{t(locale, "mixerHelp")}</p>
        </Dialog>
      )}
    </>
  );
}
