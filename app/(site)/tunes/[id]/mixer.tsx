import { useMemo, useState, useSyncExternalStore, type CSSProperties } from "react";
import { ChannelButtons } from "@/components/playback/controls";
import { Dialog } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { getTrackColor } from "@/components/ui/track-color";
import { useLocale } from "@/hooks/use-preferences";
import type { PlaybackSession } from "@/lib/audio";
import { formatChannel } from "@/lib/format";
import { t } from "@/lib/i18n";
import {
  channelColorIndex,
  getGmInstrumentName,
  midiChannelIndex,
  type MidiSong,
} from "@/lib/midi";
import { channelPrograms } from "@/lib/midi/roll-window";

interface MixerProps {
  player: PlaybackSession;
  song: MidiSong;
  mutes: ReadonlySet<number>;
  solos: ReadonlySet<number>;
  mute: (address: number) => void;
  solo: (address: number) => void;
}

export function Mixer({ song, player, mutes, solos, mute, solo }: MixerProps) {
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
  const multiPort = channels.some(({ port }) => port !== 0);
  const strips = channels.map(({ channel, port }) => {
    const address = midiChannelIndex(channel, port);
    const { program, isDrum } = programs.at(address, time);
    const id = formatChannel(channel, port, multiPort);
    const instrument = getGmInstrumentName(program, isDrum);
    const title = id + " " + instrument;
    const style = { "--ink": getTrackColor(channelColorIndex(channel, isDrum)) } as CSSProperties;
    const controls = (
      <ChannelButtons
        name={title}
        muted={mutes.has(address)}
        solo={solos.has(address)}
        onMute={() => mute(address)}
        onSolo={() => solo(address)}
      />
    );
    return { address, id, instrument, title, style, controls };
  });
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
          {t(locale, "mixer")}
          <span className="mono">{channels.length}</span>
        </button>
        <div className="channels line">
          {strips.map(({ address, style, title, instrument, controls }) => (
            <div key={address} className="channel line" style={style} title={title}>
              <i />
              <span>{multiPort ? title : instrument}</span>
              {controls}
            </div>
          ))}
        </div>
      </div>
      {open && (
        <Dialog title={t(locale, "mixer")} onDismiss={() => setOpen(false)}>
          <div className="dialogTracks">
            {strips.map(({ address, style, id, title, instrument, controls }) => (
              <div key={address} className="strip" style={style}>
                <div className="line">
                  <div className="partBtn line" title={title}>
                    <span className="id mono">{id}</span>
                    <strong>{instrument}</strong>
                  </div>
                  {controls}
                </div>
              </div>
            ))}
          </div>
          <p>{t(locale, "mixerHelp")}</p>
        </Dialog>
      )}
    </>
  );
}
