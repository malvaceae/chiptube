import type { MidiTuning, MidiMasterControl, MidiPartControl, MidiSystemMode } from "@/lib/midi";
import type { ResolvedVoiceParams } from "@/lib/sf2";
import type { PlaybackTimeline } from "../../public/worklets/midi-timeline.js";

export type PsgWaveform = "pulse50" | "pulse25" | "pulse125" | "triangle" | "noise";

type PsgVoiceSpec = Pick<
  ResolvedVoiceParams,
  "keynum" | "velocity" | "pan" | "reverbSend" | "chorusSend"
> & {
  source: "psg";
  waveform: PsgWaveform;
  bankKey?: never;
  volEnvAttack: number;
  volEnvDecay: number;
  volEnvSustainLevel: number;
  volEnvRelease: number;
};

export type WorkletVoiceSpec =
  | ({ source: "sample"; bankKey: string } & ResolvedVoiceParams)
  | PsgVoiceSpec;

export type TimelineEvent =
  | { type: "tuning"; time: number; port: number; tuning: MidiTuning }
  | (MidiPartControl & { time: number })
  | (MidiMasterControl & { time: number; port: number })
  | { time: number; type: "systemReset"; mode: MidiSystemMode; port: number }
  | { time: number; type: "partMode"; channel: number; isDrum: boolean; resetControllers: boolean }
  | {
      time: number;
      type: "noteOn";
      isDrum: boolean;
      noteId: number;
      channel: number;
      pitch: number;
      velocity: number;
      voices: WorkletVoiceSpec[];
    }
  | {
      time: number;
      type: "noteOff";
      noteId: number | null;
      channel: number;
      pitch: number;
    }
  | {
      time: number;
      type: "cc";
      channel: number;
      controller: number;
      value: number;
    }
  | {
      time: number;
      type: "pitchBend";
      channel: number;
      value: number;
    }
  | {
      time: number;
      type: "polyPressure";
      channel: number;
      pitch: number;
      value: number;
    }
  | {
      time: number;
      type: "channelPressure";
      channel: number;
      value: number;
    };

export type WorkletInboundMessage =
  | { type: "loadSampleBank"; bankKey: string; sampleData: Float32Array }
  | {
      type: "loadTimeline";
      playbackId: number;
      timeline: PlaybackTimeline | null;
      reportKeys?: boolean;
    }
  | {
      type: "updateTimeline";
      playbackId: number;
      timeline: PlaybackTimeline;
      nextLoop: boolean;
      tempo: { ratio: number; until: number };
    }
  | { type: "play"; playbackId: number }
  | { type: "pause"; playbackId: number }
  | { type: "seek"; playbackId: number; time: number }
  | { type: "setLoop"; loop: boolean }
  | { type: "setTempoScale"; tempoScale: number }
  | { type: "setMasterGain"; gain: number }
  | { type: "setChannelMuted"; channel: number; muted: boolean }
  | {
      type: "noteOn";
      isDrum: boolean;
      channel: number;
      pitch: number;
      velocity: number;
      voices: WorkletVoiceSpec[];
    }
  | { type: "noteOff"; channel: number; pitch: number }
  | { type: "cc"; channel: number; controller: number; value: number }
  | { type: "pitchBend"; channel: number; value: number }
  | { type: "channelPressure"; channel: number; value: number }
  | { type: "polyPressure"; channel: number; pitch: number; value: number }
  | { type: "panic" };

export interface PlaybackStatus {
  currentTime: number;
  durationSeconds: number;
  playing: boolean;
  ended: boolean;
  activeVoices: number;
}

export type WorkletOutboundMessage = {
  type: "status";
  playbackId: number;
  // MIDIノート番号ごとの発音元。0は消灯、絶対値はチャンネル番号 + 1、負値はドラム。
  keyChannels?: Int16Array;
  clock?: { contextTime: number; position: number; tempoScale: number };
} & PlaybackStatus;
