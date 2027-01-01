import { useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { mixState } from "@/lib/mix";
import { ChannelButtons, ClearSolos } from "@/components/playback/controls";
import { Dialog } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { panelActivation } from "@/components/ui/panel-activation";
import { getTrackColor } from "@/components/ui/track-color";
import { useLocale } from "@/hooks/use-preferences";
import type { TuneDisplay } from "@/lib/audio/tune-display";
import { formatChannel } from "@/lib/format";
import { t } from "@/lib/i18n";
import { channelColorIndex, getGmInstrumentName, midiChannelIndex } from "@/lib/midi";

interface MixerControls {
  mutes: ReadonlySet<number>;
  solos: ReadonlySet<number>;
  clearSolos: () => void;
  mute: (address: number) => void;
  solo: (address: number) => void;
}

export function Mixer({
  display,
  failure,
  ...controls
}: MixerControls & { display: TuneDisplay | null; failure: ReactNode }) {
  if (!display?.song.initialChannels.length) return <div className="mixbar">{failure}</div>;
  return (
    <>
      {failure}
      <ChannelMixer display={display} {...controls} />
    </>
  );
}

function ChannelMixer({
  display,
  mutes,
  solos,
  clearSolos,
  mute,
  solo,
}: MixerControls & { display: TuneDisplay }) {
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const { song, programs } = display;
  const time = useSyncExternalStore(display.subscribe, display.getProgramTime, () => 0);
  const channels = song.initialChannels;
  const clear = solos.size > 0 && <ClearSolos onClear={clearSolos} />;
  const multiPort = channels.some(({ port }) => port !== 0);
  const strips = channels.map(({ channel, port }) => {
    const address = midiChannelIndex(channel, port);
    const { program, isDrum } = programs.at(address, time);
    const id = formatChannel(channel, port, multiPort);
    const instrument = getGmInstrumentName(program, isDrum);
    const title = id + " " + instrument;
    const style = { "--ink": getTrackColor(channelColorIndex(channel, isDrum)) } as CSSProperties;
    const state = mixState(mutes.has(address), solos.has(address), solos.size > 0);
    const controls = (
      <ChannelButtons
        name={title}
        state={state}
        muted={mutes.has(address)}
        solo={solos.has(address)}
        onMute={() => mute(address)}
        onSolo={() => solo(address)}
      />
    );
    return { address, id, instrument, title, style, controls, state };
  });
  return (
    <>
      <div className="mixbar">
        <div className="mixActions">
          <button
            type="button"
            className="mixOpen"
            aria-haspopup="dialog"
            {...panelActivation}
            onClick={() => setOpen(true)}
          >
            <Icon name="mixer" size={17} />
            {t(locale, "mixer")}
            <span className="mono">{channels.length}</span>
          </button>
          {clear}
        </div>
        <div
          className="channels line"
          onFocus={({ currentTarget: row, target }) => {
            if (!target.matches("button:focus-visible")) return;
            const style = getComputedStyle(target);
            const gap = Math.max(
              0,
              parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset),
            );
            const button = target.getBoundingClientRect();
            const view = row.getBoundingClientRect();
            const left = view.left + gap - button.left;
            const right = button.right + gap - view.right;
            if (left > 0) row.scrollLeft -= Math.ceil(left);
            else if (right > 0) row.scrollLeft += Math.ceil(right);
          }}
        >
          {strips.map(({ address, style, title, instrument, controls, state }) => (
            <div key={address} className="channel line" style={style} title={title}>
              <i />
              <span data-mix={state} data-label={multiPort ? title : instrument}>
                {multiPort ? title : instrument}
              </span>
              {controls}
            </div>
          ))}
        </div>
      </div>
      {open && (
        <Dialog action={clear} title={t(locale, "mixer")} onDismiss={() => setOpen(false)}>
          <div className="dialogTracks">
            {strips.map(({ address, style, id, title, instrument, controls, state }) => (
              <div key={address} className="strip" style={style}>
                <div className="line">
                  <div className="partBtn line" title={title}>
                    <span className="id mono">{id}</span>
                    <strong data-mix={state}>{instrument}</strong>
                  </div>
                  {controls}
                </div>
              </div>
            ))}
          </div>
          <p>
            {t(locale, "mixerHelp")} {t(locale, "soloHelp")}
          </p>
        </Dialog>
      )}
    </>
  );
}
