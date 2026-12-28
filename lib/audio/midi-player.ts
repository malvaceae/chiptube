import { GM_DRUM_CHANNEL, midiChannelIndex, type MidiSong } from "@/lib/midi";
import { findPreset, resolveVoiceParams, type Sf2Bank } from "@/lib/sf2";
import { createSeekIndex } from "../../public/worklets/midi-seek.js";
import { waitFor } from "./cancellation";
import { requiredPresets, soundFontPreset } from "./presets";
import type {
  PlaybackStatus,
  PsgWaveform,
  WorkletInboundMessage,
  WorkletOutboundMessage,
} from "./protocol";
import { SoundFontLoader } from "./soundfont-loader";
import { compileSongTimeline, createPsgVoiceSpec, toWorkletVoiceSpec } from "./timeline";

type StatusListener = (status: PlaybackStatus) => void;

const WORKLET_URL = "/worklets/synth-processor.js";

interface LiveKey {
  current: () => void;
  sounding: (() => void) | undefined;
}

export class MidiPlayer {
  private ctx: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private initPromise: Promise<void> | null = null;
  private readonly loader: SoundFontLoader;
  private readonly sentBankKeys = new Set<string>();
  private readonly liveNotes = new Map<number, LiveKey>();
  private liveSinceLoad = false;
  private readonly initialControls = new Map<string, WorkletInboundMessage>();
  private readonly channelMutes = new Map<number, boolean>();
  private disposed = false;
  private nextTimelineId = 0;
  private loading: { controller: AbortController; autoplay: boolean } | null = null;
  private timelineId = 0;
  private playRequest = 0;
  private readonly listeners = new Set<StatusListener>();
  private status: PlaybackStatus = {
    currentTime: 0,
    durationSeconds: 0,
    playing: false,
    ended: false,
    activeVoices: 0,
  };

  constructor(options?: { soundFontBaseUrl?: string }) {
    this.loader = new SoundFontLoader(options?.soundFontBaseUrl);
  }

  subscribe(listener: StatusListener): () => void {
    this.listeners.add(listener);
    listener(this.status);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitStatus(next: PlaybackStatus): void {
    this.status = next;
    for (const listener of this.listeners) {
      listener(next);
    }
  }

  private post(message: WorkletInboundMessage): void {
    if (this.disposed) return;
    if (this.node) {
      if (message.type === "loadSampleBank") {
        // このWorklet専用のバンク。転送後の音色選択にはPCM以外の定義だけを使う。
        this.node.port.postMessage(message, [message.sampleData.buffer]);
      } else if (message.type === "loadTimeline" && message.seekIndex) {
        this.node.port.postMessage(
          message,
          Object.values(message.seekIndex).map((array) => array.buffer),
        );
      } else {
        this.node.port.postMessage(message);
      }
      if (message.type === "noteOn") this.liveSinceLoad = true;
      else if (message.type === "loadTimeline" || message.type === "panic")
        this.liveSinceLoad = false;
    } else if (
      message.type === "setMasterGain" ||
      message.type === "setLoop" ||
      message.type === "setTempoScale"
    ) {
      this.initialControls.set(message.type, message);
    }
  }

  async ensureInitialized(): Promise<void> {
    if (this.disposed || this.node) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = this.initialize().finally(() => {
      this.initPromise = null;
    });
    return this.initPromise;
  }

  private async initialize(): Promise<void> {
    const ctx = new AudioContext();
    this.ctx = ctx;
    try {
      await ctx.audioWorklet.addModule(WORKLET_URL);
      if (this.disposed) return;
      const node = new AudioWorkletNode(ctx, "chiptube-synth", {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      node.connect(ctx.destination);
      node.port.onmessage = (event: MessageEvent<WorkletOutboundMessage>) => {
        if (
          event.data?.type === "status" &&
          event.data.timelineId === this.timelineId &&
          !this.disposed
        ) {
          const { currentTime, durationSeconds, playing, ended, activeVoices } = event.data;
          if (!this.timelineId) {
            if (activeVoices !== this.status.activeVoices)
              this.emitStatus({ ...this.status, activeVoices });
            return;
          }
          this.emitStatus({ currentTime, durationSeconds, playing, ended, activeVoices });
        }
      };

      for (const message of this.initialControls.values()) node.port.postMessage(message);
      this.initialControls.clear();
      for (const [channel, muted] of this.channelMutes)
        node.port.postMessage({ type: "setChannelMuted", channel, muted });
      this.node = node;
    } catch (err) {
      if (this.ctx === ctx) {
        this.ctx = null;
        await ctx.close();
      }
      throw err;
    }
  }

  /** ブラウザの自動再生制限に対応するため、ユーザー操作を起点に AudioContext を再開する */
  async resume(): Promise<void> {
    await this.ensureInitialized();
    if (this.ctx && this.ctx.state === "suspended") {
      await this.ctx.resume();
    }
  }

  private sendBank(bankKey: string, bank: Sf2Bank): void {
    if (this.sentBankKeys.has(bankKey)) return;
    this.post({ type: "loadSampleBank", bankKey, sampleData: bank.sampleData });
    this.sentBankKeys.add(bankKey);
  }

  async loadSong(
    song: MidiSong,
    options?: { psgByChannel?: ReadonlyMap<number, PsgWaveform>; autoplay?: boolean },
  ): Promise<void> {
    if (this.disposed) return;
    this.loading?.controller.abort();
    const timelineId = ++this.nextTimelineId;
    const controller = new AbortController();
    const autoplay = options?.autoplay ?? false;
    this.loading = { controller, autoplay };
    this.playRequest++;
    this.liveNotes.clear();
    if (this.timelineId || this.liveSinceLoad) {
      // 初回読み込み前の試奏も含め、曲を取得している間に前の発音や残響を残さない。
      this.timelineId = 0;
      this.post({ type: "loadTimeline", timelineId: 0, events: [], durationSeconds: 0 });
    }
    this.emitStatus({
      currentTime: 0,
      durationSeconds: song.durationSeconds,
      playing: false,
      ended: false,
      activeVoices: 0,
    });

    const { signal } = controller;
    try {
      await waitFor(this.ensureInitialized(), signal);
      signal.throwIfAborted();
      const files = requiredPresets(song, options?.psgByChannel).map((p) => p.soundFontFile);
      const banks = await this.loader.loadMany(files, signal);
      signal.throwIfAborted();
      const events = compileSongTimeline(song, banks, options);
      this.liveNotes.clear();
      for (const [key, bank] of banks) this.sendBank(key, bank);
      this.post({
        type: "loadTimeline",
        timelineId,
        events,
        seekIndex: createSeekIndex(events, this.ctx?.sampleRate),
        durationSeconds: song.durationSeconds,
      });
      this.timelineId = timelineId;
    } catch (error) {
      if (!signal.aborted) throw error;
      return;
    } finally {
      if (this.loading?.controller === controller) this.loading = null;
    }
    if (autoplay) await this.play();
  }

  async play(): Promise<void> {
    if (this.disposed || !this.timelineId) return;
    const request = ++this.playRequest;
    try {
      await this.resume();
    } catch (error) {
      if (!this.disposed && request === this.playRequest) throw error;
      return;
    }
    if (request === this.playRequest) this.post({ type: "play" });
  }

  pause(): void {
    if (this.loading?.autoplay) this.loading.controller.abort();
    this.playRequest++;
    this.liveNotes.clear();
    this.post({ type: "pause" });
  }

  seek(timeSeconds: number): void {
    if (!Number.isFinite(timeSeconds)) return;
    this.liveNotes.clear();
    this.post({ type: "seek", time: timeSeconds });
  }

  setLoop(loop: boolean): void {
    this.post({ type: "setLoop", loop });
  }

  setTempoScale(tempoScale: number): void {
    if (!Number.isFinite(tempoScale) || tempoScale <= 0) return;
    this.post({ type: "setTempoScale", tempoScale });
  }

  setMasterGain(gain: number): void {
    if (!Number.isFinite(gain)) return;
    this.post({ type: "setMasterGain", gain });
  }

  setChannelMuted(channel: number, muted: boolean): void {
    if (this.disposed || !Number.isInteger(channel) || channel < 0 || channel >= 4096) return;
    this.channelMutes.set(channel, muted);
    if (muted) {
      for (const key of this.liveNotes.keys()) {
        if (key >> 7 === channel) this.liveNotes.delete(key);
      }
    }
    this.post({ type: "setChannelMuted", channel, muted });
  }

  pressNote(params: {
    port?: number;
    isDrum?: boolean;
    channel: number;
    pitch: number;
    velocity: number;
    program?: number;
    psgWaveform?: PsgWaveform;
  }) {
    const {
      port = 0,
      channel: localChannel,
      pitch,
      velocity,
      psgWaveform,
      program: programNumber,
    } = params;
    const channel = midiChannelIndex(localChannel, port);
    const isDrum = params.isDrum ?? localChannel === GM_DRUM_CHANNEL;
    const key = channel * 128 + pitch;
    // 再打鍵の音源を取得している間は、前の発音だけを離すことができる。
    const release = () => {
      const held = this.liveNotes.get(key);
      if (!held) return;
      if (held.current === release) this.liveNotes.delete(key);
      else if (held.sounding !== release) return;
      if (!held.sounding) return;
      held.sounding = undefined;
      this.post({ type: "noteOff", channel, pitch });
    };
    const start = async () => {
      if (this.disposed || this.channelMutes.get(channel)) return;
      if (
        !Number.isInteger(port) ||
        port < 0 ||
        port > 255 ||
        !Number.isInteger(localChannel) ||
        localChannel < 0 ||
        localChannel > 15 ||
        !Number.isInteger(pitch) ||
        pitch < 0 ||
        pitch > 127 ||
        !Number.isInteger(velocity) ||
        velocity < 0 ||
        velocity > 127
      )
        return;
      if (velocity === 0) {
        this.liveNotes.get(key)?.current();
        return;
      }
      const held = { current: release, sounding: this.liveNotes.get(key)?.sounding };
      this.liveNotes.set(key, held);
      try {
        await this.resume();
        if (this.liveNotes.get(key) !== held) return;
        if (psgWaveform) {
          this.post({
            type: "noteOn",
            isDrum,
            channel,
            pitch,
            velocity,
            voices: [createPsgVoiceSpec({ waveform: psgWaveform, pitch, velocity })],
          });
          held.sounding = release;
          return;
        }

        const {
          soundFontFile: bankKey,
          bank: bankNumber,
          program,
        } = soundFontPreset(isDrum, programNumber ?? 0);
        const bank = await this.loader.load(bankKey);
        if (this.liveNotes.get(key) !== held) return;
        const preset = findPreset(bank, bankNumber, program);
        const voices = preset
          ? resolveVoiceParams(bank, preset, pitch, velocity).map((v) =>
              toWorkletVoiceSpec(bankKey, v),
            )
          : [];
        if (voices.length) this.sendBank(bankKey, bank);
        this.post({ type: "noteOn", channel, pitch, velocity, voices, isDrum });
        held.sounding = release;
      } catch (error) {
        if (this.liveNotes.get(key) !== held) return;
        release();
        throw error;
      }
    };
    return { ready: start(), release };
  }

  panic(): void {
    if (this.loading?.autoplay) this.loading.controller.abort();
    this.playRequest++;
    this.liveNotes.clear();
    this.post({ type: "panic" });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.loading?.controller.abort();
    this.loader.dispose();
    this.liveNotes.clear();
    this.initialControls.clear();
    this.channelMutes.clear();
    this.listeners.clear();
    if (this.node) {
      this.node.port.close();
      this.node.disconnect();
      this.node = null;
    }
    this.sentBankKeys.clear();
    const ctx = this.ctx;
    this.ctx = null;
    if (ctx) await ctx.close();
  }
}
