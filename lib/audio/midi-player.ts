import type { MidiSong } from "@/lib/midi";
import { findPreset, resolveVoiceParams, type Sf2Bank } from "@/lib/sf2";
import { requiredPresets, soundFontPreset } from "./presets";
import type {
  PlaybackStatus,
  PsgWaveform,
  WorkletInboundMessage,
  WorkletOutboundMessage,
} from "./protocol";
import { SoundFontLoader } from "./soundfont-loader";
import { compileSongTimeline, createPsgVoiceSpec, toWorkletVoiceSpec } from "./timeline";

export type StatusListener = (status: PlaybackStatus) => void;

const WORKLET_URL = "/worklets/synth-processor.js";

export class MidiPlayer {
  private ctx: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private initPromise: Promise<void> | null = null;
  private readonly loader: SoundFontLoader;
  private readonly sentBankKeys = new Set<string>();
  private readonly pendingNotes = new Set<{ channel: number; pitch: number }>();
  private liveSinceLoad = false;
  private readonly initialControls = new Map<string, WorkletInboundMessage>();
  private readonly channelMutes = new Map<number, boolean>();
  private disposed = false;
  private loadRequest = 0;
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

  getStatus(): PlaybackStatus {
    return this.status;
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
      this.node.port.postMessage(message);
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
    options?: { psgByChannel?: ReadonlyMap<number, PsgWaveform> },
  ): Promise<void> {
    if (this.disposed) return;
    const timelineId = ++this.loadRequest;
    this.pendingNotes.clear();
    if (this.timelineId || this.liveSinceLoad) {
      // 初回読み込み前の試奏も含め、曲を取得している間に前の発音や残響を残さない。
      this.playRequest++;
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

    const isCurrent = () => !this.disposed && this.loadRequest === timelineId;
    try {
      await this.ensureInitialized();
      if (!isCurrent()) return;
      const files = requiredPresets(song, options?.psgByChannel).map((p) => p.soundFontFile);
      const banks = await this.loader.loadMany(files);
      if (!isCurrent()) return;
      const events = compileSongTimeline(song, banks, options);
      this.pendingNotes.clear();
      for (const [key, bank] of banks) this.sendBank(key, bank);
      this.post({
        type: "loadTimeline",
        timelineId,
        events,
        durationSeconds: song.durationSeconds,
      });
      this.timelineId = timelineId;
    } catch (error) {
      if (isCurrent()) throw error;
    }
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
    this.playRequest++;
    this.pendingNotes.clear();
    this.post({ type: "pause" });
  }

  seek(timeSeconds: number): void {
    this.pendingNotes.clear();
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
    if (this.disposed) return;
    this.channelMutes.set(channel, muted);
    if (muted) this.cancelPending(channel);
    this.post({ type: "setChannelMuted", channel, muted });
  }

  private cancelPending(channel: number, pitch?: number): void {
    for (const note of this.pendingNotes) {
      if (note.channel === channel && (pitch === undefined || note.pitch === pitch))
        this.pendingNotes.delete(note);
    }
  }

  async triggerNoteOn(params: {
    channel: number;
    pitch: number;
    velocity: number;
    program?: number;
    psgWaveform?: PsgWaveform;
  }): Promise<void> {
    if (this.disposed) return;
    const { channel, pitch, velocity, psgWaveform } = params;
    if (velocity === 0) return this.triggerNoteOff(channel, pitch);
    if (this.channelMutes.get(channel)) return;
    // 遅れて準備できた音が、先に鳴った同鍵の新しい試奏を離鍵しないようにする。
    this.cancelPending(channel, pitch);
    const request = { channel, pitch };
    this.pendingNotes.add(request);
    try {
      await this.resume();
      if (!this.pendingNotes.has(request)) return;
      if (psgWaveform) {
        this.post({
          type: "noteOn",
          channel,
          pitch,
          velocity,
          voices: [createPsgVoiceSpec({ waveform: psgWaveform, pitch, velocity })],
        });
        return;
      }

      const {
        soundFontFile: bankKey,
        bank: bankNumber,
        program,
      } = soundFontPreset(channel, params.program ?? 0);
      const bank = await this.loader.load(bankKey);
      if (!this.pendingNotes.has(request)) return;
      const preset = findPreset(bank, bankNumber, program);
      const voices = preset
        ? resolveVoiceParams(bank, preset, pitch, velocity).map((v) =>
            toWorkletVoiceSpec(bankKey, v),
          )
        : [];
      if (voices.length) this.sendBank(bankKey, bank);
      this.post({ type: "noteOn", channel, pitch, velocity, voices });
    } catch (error) {
      if (this.pendingNotes.has(request)) throw error;
    } finally {
      this.pendingNotes.delete(request);
    }
  }

  triggerNoteOff(channel: number, pitch: number): void {
    this.cancelPending(channel, pitch);
    this.post({ type: "noteOff", channel, pitch });
  }

  panic(): void {
    this.playRequest++;
    this.pendingNotes.clear();
    this.post({ type: "panic" });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.pendingNotes.clear();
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
