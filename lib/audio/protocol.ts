import type { Sf2Modulator, Sf2SampleMode } from "@/lib/sf2";

export type PsgWaveform = "pulse50" | "pulse25" | "pulse125" | "triangle" | "noise";

export interface WorkletVoiceSpec {
  source: "sample" | "psg";
  waveform?: PsgWaveform;
  bankKey?: string;
  presetId?: number;
  stereoRight?: number;
  sampleRate?: number;
  start?: number;
  end?: number;
  loopStart?: number;
  loopEnd?: number;
  sampleMode?: Sf2SampleMode;
  keynum: number;
  velocity: number;
  rootKey?: number;
  scaleTuning?: number;
  coarseTune?: number;
  fineTuneCents?: number;
  attenuationCb: number;
  pan?: number;
  reverbSend?: number;
  chorusSend?: number;
  volEnvDelay?: number;
  volEnvAttack?: number;
  volEnvHold?: number;
  volEnvDecay?: number;
  volEnvSustainGain?: number;
  /** FluidSynth エンベロープ空間のサステインレベル (0..1、1 - sustainVolEnv / 1000) */
  volEnvSustainLevel?: number;
  volEnvRelease?: number;
  modEnvDelay?: number;
  modEnvAttack?: number;
  modEnvHold?: number;
  modEnvDecay?: number;
  modEnvSustain?: number;
  modEnvRelease?: number;
  modEnvToPitchCents?: number;
  modEnvToFilterFcCents?: number;
  initialFilterFcCents?: number;
  initialFilterQDb?: number;
  vibLfoDelay?: number;
  vibLfoFreqHz?: number;
  vibLfoToPitchCents?: number;
  modLfoDelay?: number;
  modLfoFreqHz?: number;
  modLfoToPitchCents?: number;
  modLfoToFilterFcCents?: number;
  modLfoToVolumeCb?: number;
  exclusiveClass: number;
  dynamicModulators?: Sf2Modulator[];
}

export type TimelineEvent =
  | {
      time: number;
      type: "noteOn";
      noteId: number;
      channel: number;
      pitch: number;
      velocity: number;
      voices: WorkletVoiceSpec[];
    }
  | {
      time: number;
      type: "noteOff";
      noteId: number;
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
  | { type: "clearSampleBanks" }
  | { type: "loadTimeline"; events: TimelineEvent[]; durationSeconds: number }
  | { type: "play" }
  | { type: "pause" }
  | { type: "seek"; time: number }
  | { type: "setLoop"; loop: boolean }
  | { type: "setTempoScale"; tempoScale: number }
  | { type: "setMasterGain"; gain: number }
  | { type: "setChannelMuted"; channel: number; muted: boolean }
  | {
      type: "noteOn";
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

export type WorkletOutboundMessage = { type: "status" } & PlaybackStatus;
