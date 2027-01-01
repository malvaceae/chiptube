import { GM_DRUM_CHANNEL, midiChannelIndex, type MidiSong } from "@/lib/midi";
import { findPreset, resolveVoiceParams, type Sf2Bank } from "@/lib/sf2";
import { prepareTimeline, timeAfterEdit } from "../../public/worklets/midi-timeline.js";
import { AudioOutput } from "./audio-output";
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
import { MIDI_PORT_COUNT, isMidiChannelIndex } from "../../public/worklets/midi-settings.js";

type StatusListener = (status: PlaybackStatus) => void;
type PlaybackClock = NonNullable<WorkletOutboundMessage["clock"]>;

export const STOPPED: PlaybackStatus = {
  currentTime: 0,
  durationSeconds: 0,
  playedSeconds: 0,
  playedSongSeconds: 0,
  playing: false,
  ended: false,
  activeVoices: 0,
};

interface LiveKey {
  current: () => void;
  sounding: (() => void) | undefined;
}

export class MidiPlayer {
  private readonly output: AudioOutput;
  private readonly loader = new SoundFontLoader();
  private readonly sentBankKeys = new Set<string>();
  private readonly liveNotes = new Map<number, LiveKey>();
  private liveSinceLoad = false;
  private auditions: AbortController | null = null;
  private readonly initialControls = new Map<string, WorkletInboundMessage>();
  private readonly channelMutes = new Map<number, boolean>();
  private disposed = false;
  private nextPlaybackId = 0;
  private loading: { controller: AbortController; startTime: number } | null = null;
  private playbackId = 0;
  private updateId = 0;
  private starting: AbortController | null = null;
  private readonly listeners = new Set<StatusListener>();
  private status = STOPPED;
  private clock?: PlaybackClock;
  private start?: Readonly<{ position: number; time: number }>;
  private readonly keyFrames: { clock: PlaybackClock; keys: Int16Array }[] = [];

  constructor(options?: { onFailure?: (error: Error) => void }) {
    this.output = new AudioOutput({
      connected: () => {
        for (const message of this.initialControls.values()) this.output.post(message);
        for (const [channel, muted] of this.channelMutes)
          this.output.post({ type: "setChannelMuted", channel, muted });
        this.initialControls.clear();
      },
      receive: (message) => this.receive(message),
      failed: (error) => {
        void this.dispose().catch(() => console.error("Failed to close audio output."));
        options?.onFailure?.(error);
      },
    });
  }

  private receive(message: WorkletOutboundMessage) {
    if (this.disposed || message.playbackId !== this.playbackId) return;
    const { currentTime, durationSeconds, playing, ended, activeVoices } = message;
    // Workletは再生・シーク後の最初の合成前に時計を送る。再開時は周回数を引き継ぐ。
    if (!this.clock && message.clock)
      this.start = { position: message.clock.position, time: currentTime };
    this.clock = playing ? message.clock : undefined;
    if (!playing) this.keyFrames.length = 0;
    else if (this.clock && message.keyChannels) {
      const last = this.keyFrames.at(-1);
      // 定期通知直後の速度変更では、次の合成前にWorkletが初期化済みの鍵盤を再送する。
      if (
        last?.clock.position === this.clock.position &&
        last.clock.tempoScale !== this.clock.tempoScale &&
        !message.keyChannels.some(Boolean)
      ) {
        last.clock = this.clock;
      } else {
        // 出力遅延分だけ先行する報告を、ループ回数を含めた音声時計に合わせる。30Hzで約1秒分。
        if (this.keyFrames.length === 32) this.keyFrames.shift();
        this.keyFrames.push({ clock: this.clock, keys: message.keyChannels });
      }
    }
    if (!this.playbackId) {
      if (activeVoices !== this.status.activeVoices)
        this.emitStatus({ ...this.status, activeVoices });
      return;
    }
    const { playedSeconds, playedSongSeconds } = message;
    this.emitStatus({
      currentTime,
      durationSeconds,
      playing,
      ended,
      activeVoices,
      playedSeconds,
      playedSongSeconds,
    });
  }

  get playbackStart() {
    return this.clock && this.start;
  }

  soundingKeysAt(position: number) {
    for (let i = this.keyFrames.length - 1; i >= 0; i--) {
      if (this.keyFrames[i].clock.position <= position) return this.keyFrames[i].keys;
    }
    return null;
  }

  positionAt(timeStamp: number) {
    if (!this.playbackId || !this.clock || this.disposed) return null;
    const time = this.output.contextTimeAt(timeStamp);
    if (time === null) return null;
    // 作品では出力待ちの音に変更後の速度を適用しない。鍵盤通知のないStudioでは最新の時計を使う。
    let clock = this.clock;
    for (let i = this.keyFrames.length - 1; i >= 0; i--) {
      clock = this.keyFrames[i].clock;
      if (clock.contextTime <= time) break;
    }
    const { position, contextTime, tempoScale } = clock;
    return Math.max(0, position + (time - contextTime) * tempoScale);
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
    if (this.output.connected) {
      this.output.post(message);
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

  resume(): Promise<void> {
    return this.output.resume();
  }

  suspend() {
    this.output.suspend();
  }

  private sendBank(bankKey: string, bank: Sf2Bank): void {
    if (this.sentBankKeys.has(bankKey)) return;
    this.post({ type: "loadSampleBank", bankKey, sampleData: bank.sampleData });
    this.sentBankKeys.add(bankKey);
  }

  private advancePlaybackId() {
    this.keyFrames.length = 0;
    this.clock = undefined;
    if (this.playbackId) this.playbackId = ++this.nextPlaybackId;
    return this.playbackId;
  }

  private clearTimeline(durationSeconds: number) {
    this.updateId++;
    this.keyFrames.length = 0;
    this.clock = undefined;
    this.starting?.abort();
    this.liveNotes.clear();
    if (this.playbackId || this.liveSinceLoad) {
      // 初回読み込み前の試奏も含め、曲を取得している間に前の発音や残響を残さない。
      this.playbackId = 0;
      this.post({ type: "loadTimeline", playbackId: 0, timeline: null });
    }
    this.emitStatus({ ...STOPPED, durationSeconds });
  }

  unload(handoff = false): void {
    if (handoff) this.loader.retainForHandoff();
    this.loading?.controller.abort();
    this.clearTimeline(0);
    this.auditions?.abort();
    this.auditions = null;
    for (const [channel, muted] of this.channelMutes) {
      if (muted) this.post({ type: "setChannelMuted", channel, muted: false });
    }
    this.channelMutes.clear();
    this.initialControls.clear();
  }

  private async prepareTimeline(
    song: MidiSong,
    psgByChannel: ReadonlyMap<number, PsgWaveform> | undefined,
    signal: AbortSignal,
  ) {
    const files = requiredPresets(song, psgByChannel).map((p) => p.soundFontFile);
    const banks = await this.loader.loadMany(files, signal);
    signal.throwIfAborted();
    const events = compileSongTimeline(song, banks, { psgByChannel });
    const timeline = prepareTimeline(events, song.durationSeconds, this.output.sampleRate);
    for (const [key, bank] of banks) this.sendBank(key, bank);
    return timeline;
  }

  async updateSong(
    song: MidiSong,
    options: {
      signal: AbortSignal;
      psgByChannel?: ReadonlyMap<number, PsgWaveform>;
      nextLoop: boolean;
      tempo: { ratio: number; until: number };
    },
  ) {
    const { signal, psgByChannel, nextLoop, tempo } = options;
    if (!this.playbackId || this.disposed || signal.aborted) return false;
    // シークは通知の再生IDだけを変える。音源待ちの編集は同じ曲の最新の要求なら引き継ぐ。
    const updateId = ++this.updateId;
    const timeline = await this.prepareTimeline(song, psgByChannel, signal);
    if (signal.aborted || updateId !== this.updateId || this.disposed) return false;
    if (!nextLoop) this.liveNotes.clear();
    const anchor = this.clock;
    const playbackId = nextLoop ? this.playbackId : this.advancePlaybackId();
    if (!nextLoop && anchor) {
      // 復元中には音声時計が届かない。変更後の位置で止めて、最初の通知で同期し直す。
      const at = anchor.tempoScale === 0 ? anchor.position : this.status.currentTime;
      const position = Math.min(song.durationSeconds, timeAfterEdit(at, tempo));
      this.clock = { contextTime: anchor.contextTime, position, tempoScale: 0 };
    }
    this.post({ type: "updateTimeline", timeline, playbackId, nextLoop, tempo });
    return true;
  }

  async loadSong(
    song: MidiSong,
    options?: {
      psgByChannel?: ReadonlyMap<number, PsgWaveform>;
      reportKeys?: boolean;
      startTime?: number;
    },
  ): Promise<boolean> {
    if (this.disposed) return false;
    if (this.loading) {
      this.loader.retainForHandoff();
      this.loading.controller.abort();
    }
    const playbackId = ++this.nextPlaybackId;
    const controller = new AbortController();
    this.loading = { controller, startTime: options?.startTime ?? 0 };
    this.clearTimeline(song.durationSeconds);

    const { signal } = controller;
    // 再開を拒否されても曲の準備を完了し、次の再生操作で再試行できるようにする。
    const activation = this.resume().then(
      () => null,
      (error: unknown) => ({ error }),
    );
    try {
      if (!this.output.connected) await waitFor(this.output.ensureInitialized(), signal);
      signal.throwIfAborted();
      const timeline = await this.prepareTimeline(song, options?.psgByChannel, signal);
      signal.throwIfAborted();
      this.liveNotes.clear();
      this.post({ type: "loadTimeline", playbackId, timeline, reportKeys: options?.reportKeys });
      this.playbackId = playbackId;
      if (this.loading.startTime > 0) this.seek(this.loading.startTime);
      const failed = await waitFor(activation, signal);
      signal.throwIfAborted();
      if (failed) throw failed.error;
      this.post({ type: "play", playbackId: this.advancePlaybackId() });
      return true;
    } catch (error) {
      if (!signal.aborted) throw error;
      return false;
    } finally {
      if (this.loading?.controller === controller) this.loading = null;
    }
  }

  async play(): Promise<boolean> {
    if (this.disposed || !this.playbackId) return false;
    this.loading?.controller.abort();
    this.starting?.abort();
    const controller = new AbortController();
    this.starting = controller;
    try {
      await waitFor(this.resume(), controller.signal);
      if (controller.signal.aborted) return false;
      this.post({ type: "play", playbackId: this.advancePlaybackId() });
      return true;
    } catch (error) {
      if (!controller.signal.aborted) throw error;
      return false;
    } finally {
      if (this.starting === controller) this.starting = null;
    }
  }

  pause(): void {
    this.updateId++;
    this.loading?.controller.abort();
    this.starting?.abort();
    this.liveNotes.clear();
    this.post({ type: "pause", playbackId: this.advancePlaybackId() });
  }

  seek(timeSeconds: number): void {
    if (!Number.isFinite(timeSeconds)) return;
    this.liveNotes.clear();
    if (this.loading && !this.playbackId) {
      // 保留したシークが届くまでは試奏の離鍵も無効になるため、発音中の音は先に消す。
      if (this.liveSinceLoad) this.post({ type: "panic" });
      this.loading.startTime = timeSeconds;
      return;
    }
    this.post({ type: "seek", playbackId: this.advancePlaybackId(), time: timeSeconds });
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
    if (this.disposed || !isMidiChannelIndex(channel)) return;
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
    volume?: number;
    pan?: number;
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
    const auditionMix = () => {
      // 停止中の試奏にトラックの設定を使う。再生中は曲のCCによる音量・パンの変化を維持する。
      if (this.playbackId && !this.status.ended) return;
      for (const [controller, value] of [
        [7, params.volume],
        [10, params.pan],
      ] as const) {
        if (value !== undefined && Number.isInteger(value) && value >= 0 && value <= 127)
          this.post({ type: "cc", channel, controller, value });
      }
    };
    const start = async () => {
      if (this.disposed || this.channelMutes.get(channel)) return;
      if (
        !Number.isInteger(port) ||
        port < 0 ||
        port >= MIDI_PORT_COUNT ||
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
      this.auditions ??= new AbortController();
      const { signal } = this.auditions;
      try {
        if (psgWaveform) {
          await waitFor(this.resume(), signal);
          if (this.liveNotes.get(key) !== held) return;
          auditionMix();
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
        const active = waitFor(this.resume(), signal);
        let bank: Sf2Bank;
        if (this.output.connected) {
          [, bank] = await Promise.all([active, this.loader.load(bankKey, signal)]);
        } else {
          await active;
          if (this.liveNotes.get(key) !== held) return;
          bank = await this.loader.load(bankKey, signal);
        }
        if (this.liveNotes.get(key) !== held) return;
        const preset = findPreset(bank, bankNumber, program);
        const voices = preset
          ? resolveVoiceParams(bank, preset, pitch, velocity).map((v) =>
              toWorkletVoiceSpec(bankKey, v),
            )
          : [];
        if (voices.length) this.sendBank(bankKey, bank);
        auditionMix();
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

  async dispose(): Promise<void> {
    this.disposed = true;
    this.loading?.controller.abort();
    this.liveNotes.clear();
    this.auditions?.abort();
    this.auditions = null;
    this.loader.dispose();
    this.initialControls.clear();
    this.channelMutes.clear();
    this.listeners.clear();
    this.starting?.abort();
    this.sentBankKeys.clear();
    await this.output.dispose();
  }
}
