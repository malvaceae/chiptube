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
  private readonly loadedBanks = new Map<string, Sf2Bank>();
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
    this.node?.port.postMessage(message);
  }

  async ensureInitialized(): Promise<void> {
    if (this.node && this.ctx) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      const ctx = new AudioContext();
      await ctx.audioWorklet.addModule(WORKLET_URL);
      const node = new AudioWorkletNode(ctx, "chiptube-synth", {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      node.connect(ctx.destination);
      node.port.onmessage = (event: MessageEvent<WorkletOutboundMessage>) => {
        if (event.data?.type === "status") {
          const { currentTime, durationSeconds, playing, ended, activeVoices } = event.data;
          this.emitStatus({ currentTime, durationSeconds, playing, ended, activeVoices });
        }
      };

      this.ctx = ctx;
      this.node = node;
    })();

    try {
      await this.initPromise;
    } catch (err) {
      this.initPromise = null;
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

  private syncBanksToWorklet(banks: ReadonlyMap<string, Sf2Bank>): void {
    for (const [bankKey, bank] of banks) {
      this.loadedBanks.set(bankKey, bank);
      if (!this.sentBankKeys.has(bankKey)) {
        this.sentBankKeys.add(bankKey);
        this.post({
          type: "loadSampleBank",
          bankKey,
          sampleData: bank.sampleData,
        });
      }
    }
  }

  async loadSong(
    song: MidiSong,
    options?: { psgByChannel?: ReadonlyMap<number, PsgWaveform> },
  ): Promise<void> {
    await this.ensureInitialized();
    const files = requiredPresets(song, options?.psgByChannel).map((p) => p.soundFontFile);
    const banks = await this.loader.loadMany(files);
    this.syncBanksToWorklet(banks);

    const events = compileSongTimeline(song, banks, options);
    this.post({
      type: "loadTimeline",
      events,
      durationSeconds: song.durationSeconds,
    });
  }

  async play(): Promise<void> {
    await this.resume();
    this.post({ type: "play" });
  }

  pause(): void {
    this.post({ type: "pause" });
  }

  seek(timeSeconds: number): void {
    this.post({ type: "seek", time: timeSeconds });
  }

  setLoop(loop: boolean): void {
    this.post({ type: "setLoop", loop });
  }

  setTempoScale(tempoScale: number): void {
    this.post({ type: "setTempoScale", tempoScale });
  }

  setMasterGain(gain: number): void {
    this.post({ type: "setMasterGain", gain });
  }

  setChannelMuted(channel: number, muted: boolean): void {
    this.post({ type: "setChannelMuted", channel, muted });
  }

  /** Studio / Web MIDI 入力向けのリアルタイム単音発音 (SF2 または PSG 波形) */
  async triggerNoteOn(params: {
    channel: number;
    pitch: number;
    velocity: number;
    program?: number;
    psgWaveform?: PsgWaveform;
  }): Promise<void> {
    await this.resume();

    if (params.psgWaveform) {
      this.post({
        type: "noteOn",
        channel: params.channel,
        pitch: params.pitch,
        velocity: params.velocity,
        voices: [
          createPsgVoiceSpec({
            waveform: params.psgWaveform,
            pitch: params.pitch,
            velocity: params.velocity,
          }),
        ],
      });
      return;
    }

    const {
      soundFontFile: bankKey,
      bank: bankNumber,
      program,
    } = soundFontPreset(params.channel, params.program ?? 0);
    let bank = this.loadedBanks.get(bankKey);
    if (!bank) {
      bank = await this.loader.load(bankKey);
      this.syncBanksToWorklet(new Map([[bankKey, bank]]));
    }

    const preset = findPreset(bank, bankNumber, program);
    if (!preset) return;
    const voices = resolveVoiceParams(bank, preset, params.pitch, params.velocity).map((v) =>
      toWorkletVoiceSpec(bankKey, v),
    );
    if (voices.length === 0) return;

    this.post({
      type: "noteOn",
      channel: params.channel,
      pitch: params.pitch,
      velocity: params.velocity,
      voices,
    });
  }

  triggerNoteOff(channel: number, pitch: number): void {
    this.post({ type: "noteOff", channel, pitch });
  }

  panic(): void {
    this.post({ type: "panic" });
  }

  async dispose(): Promise<void> {
    this.listeners.clear();
    if (this.node) {
      this.node.disconnect();
      this.node = null;
    }
    if (this.ctx) {
      await this.ctx.close();
      this.ctx = null;
    }
    this.initPromise = null;
    this.sentBankKeys.clear();
  }
}
