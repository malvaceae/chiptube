// @ts-check
import { resetChannelControllers, setController } from "./midi-channel.js";
import { clearKeys } from "./midi-ports.js";

/** @typedef {import("./midi-channel.js").Channel} Channel */
/** @typedef {import("./channel-mode.js").HeldKey} HeldKey */
/** @typedef {import("./voice.js").Voice} Voice */

/** @type {HeldKey["voices"]} */
const SILENT_VOICES = [];

export class MidiPerformance {
  /**
   * @param {import("./voice-renderer.js").VoiceRenderer} renderer
   * @param {Readonly<{playing:boolean}>} transport
   */
  constructor(renderer, transport) {
    this.renderer = renderer;
    this.pool = renderer.pool;
    this.ports = this.pool.ports;
    this.transport = transport;
  }

  /** @param {Channel} ch */
  silenceKeys(ch) {
    // 曲の離鍵で開始鍵が戻っても、消音した音自体は再開しない。
    for (const key of ch.songKeys.notes) key.voices = SILENT_VOICES;
    ch.liveKeys.clear();
    if (ch.lastNoteId === undefined) ch.lastNoteHeld = false;
  }

  clearLiveKeys() {
    for (const i of this.ports.indices) {
      const ch = this.ports.channels[i];
      if (this.renderer.paused) {
        ch.liveKeys.clear();
        if (ch.lastNoteId === undefined) ch.lastNoteHeld = false;
      } else this.silenceKeys(ch);
    }
  }

  /** @param {number} channel @param {number} controller @param {number} value */
  changeMode(channel, controller, value) {
    if (!this.ports.changeMode(channel, controller, value)) return;
    const port = channel >>> 4;
    for (const voice of this.renderer.controlledVoices()) {
      // 無効なチャンネルにはペダル解除が届かないため、保持中の音もここで離す。
      if (voice.channel >>> 4 !== port || voice.tailChannel) continue;
      voice.sustained = voice.sostenuto = false;
      this.pool.releaseKey(voice);
    }
  }

  /** @param {number} channel @param {boolean} muted */
  setChannelMuted(channel, muted) {
    const ch = this.ports.channelState(channel);
    if (!ch) return;
    ch.muted = Boolean(muted);
    if (ch.muted) {
      this.silenceKeys(ch);
      this.renderer.discardPausedChannel(channel);
      for (const v of this.pool.active) {
        if (v.channel === channel) {
          v.mute(this.pool.frame);
        }
      }
    }
  }

  /** @param {number} port @param {import("../../lib/midi/types").MidiTuning} tuning */
  applyTuning(port, tuning) {
    const program = this.ports.applyTuning(port, tuning);
    if (program === undefined) return;
    if (program !== null) {
      for (const v of this.pool.active) {
        if (v.tailChannel || v.channel >>> 4 !== port) continue;
        const ch = this.ports.channels[v.channel];
        if (ch.tuningProgram === program) v.captureTuning(this.ports.tuningProgram(v.channel, ch));
      }
    }
    this.pool.nextControlFrame = this.pool.frame;
  }

  /** @param {number} port @param {import("../../lib/midi/types").MidiSystemMode} mode */
  systemReset(port, mode) {
    if (!this.ports.resetPort(port, mode)) return;
    this.renderer.resetPort(port);
  }

  releaseSongVoices(loop = false) {
    for (const i of this.ports.indices) this.ports.channels[i].songKeys.clear();
    for (const v of this.pool.active) {
      v.sostenuto = false;
      if (v.noteId === undefined && !v.sustained) continue;
      v.sustained = false;
      this.pool.releaseKey(v);
    }
    if (!loop) return;
    for (const voice of this.pool.active) {
      if (voice.tailChannel || (!voice.released && !voice.releasePending)) continue;
      // 前周末尾の音量・調律を次周のコントローラーで上書きしない。
      voice.tailChannel = this.ports.channels[voice.channel];
      voice.tailChannel.retained = true;
    }
  }

  /** @param {Channel} ch @param {number} pitch @param {number | undefined} noteId */
  beginKey(ch, pitch, noteId) {
    const keys = noteId === undefined ? ch.liveKeys : ch.songKeys;
    if (this.renderer.paused && noteId === undefined) {
      const prior =
        ch.mono || ch.cc[68] >= 64 || keys.lastPitch >= 0 ? keys.lastPitch : ch.lastNotePitch;
      keys.lastPitch = pitch;
      return ch.cc[65] >= 64 ? prior : -1;
    }
    const prior = ch.mono || ch.cc[68] >= 64 ? keys.lastPitch : ch.lastNotePitch;
    const portaStartKey =
      ch.portamentoFromKey >= 0 ? ch.portamentoFromKey : ch.cc[65] >= 64 ? prior : -1;
    keys.lastPitch = pitch;
    if (ch.portamentoFromKey >= 0) {
      ch.portamentoFromKey = -1;
      ch.cc[84] = 0;
      ch.revision++;
    }
    ch.lastNotePitch = pitch;
    ch.lastNoteId = noteId;
    ch.lastNoteHeld = true;
    return portaStartKey;
  }

  /**
   * @param {number} channel
   * @param {number} pitch
   * @param {number} velocity
   * @param {HeldKey["voices"]} voiceSpecs
   * @param {number} [noteId]
   * @param {boolean} [isDrum]
   */
  noteOn(channel, pitch, velocity, voiceSpecs, noteId, isDrum) {
    const ch = this.ports.performanceChannel(channel);
    if (!ch) return;
    if (velocity <= 0) return this.noteOff(channel, pitch, noteId);
    const mono = ch.mono || ch.cc[68] >= 64;
    const keys = noteId === undefined ? ch.liveKeys : ch.songKeys;
    if (ch.muted) voiceSpecs = SILENT_VOICES;
    const previous = keys.press(mono, pitch, velocity, voiceSpecs, noteId, isDrum ?? ch.rhythm);
    if (mono && !previous) {
      for (const v of this.pool.active) {
        if (
          v.channel === channel &&
          !v.tailChannel &&
          v.sustained &&
          (v.noteId === undefined) === (noteId === undefined)
        ) {
          v.sustained = v.sostenuto = false;
          this.pool.releaseKey(v);
        }
      }
    }
    if (keys.current) this.playKey(ch, channel, keys.current, previous);
  }

  /** @param {Channel} ch @param {number} channel @param {HeldKey} key @param {Pick<HeldKey, "pitch" | "noteId"> | undefined} from */
  playKey(ch, channel, key, from) {
    const { pitch, noteId } = key;
    // CC84は音域外の鍵やミュート中の押鍵でも消費する。
    const audition = this.renderer.paused && noteId === undefined;
    if (audition) this.renderer.startAudition();
    const fromPitch = from?.pitch ?? (audition ? -1 : ch.portamentoFromKey);
    const portaStartKey = this.beginKey(ch, pitch, noteId);
    // 試奏と曲は別々に再打鍵し、CC84は同じ入力元の指定鍵にもレガートを適用する。
    let legato = false;
    for (const v of this.pool.active) {
      if (
        v.channel !== channel ||
        v.tailChannel ||
        (v.noteId === undefined) !== (noteId === undefined)
      )
        continue;
      if (
        v.midiPitch === fromPitch &&
        (!from || from.noteId === v.noteId) &&
        !v.released &&
        !v.releasePending &&
        !v.sustained &&
        v.endFrame === Infinity
      ) {
        v.legatoSource = true;
        legato = true;
      } else if (v.midiPitch === pitch) this.keyUp(v, ch);
    }

    this.pool.start(channel, key, portaStartKey, legato);
  }

  /** @param {number} channel @param {number} pitch @param {number | null} [noteId] */
  noteOff(channel, pitch, noteId) {
    const ch = this.ports.performanceChannel(channel);
    if (!ch) return;
    if (!this.renderer.paused || noteId !== undefined) {
      if (ch.lastNotePitch === pitch && ch.lastNoteId === noteId) ch.lastNoteHeld = false;
      if (!ch.lastNoteHeld && ch.cc[65] < 64) ch.lastNotePitch = -1;
    }
    if (noteId === null) return;
    const keys = noteId === undefined ? ch.liveKeys : ch.songKeys;
    const previous = keys.release(pitch, noteId);
    if (!keys.current && ch.cc[65] < 64) keys.lastPitch = -1;
    if (previous && (ch.mono || ch.cc[68] >= 64)) {
      this.playKey(ch, channel, previous, { pitch, noteId });
      return;
    }

    for (const v of this.pool.active) {
      if (v.channel === channel && v.midiPitch === pitch && v.noteId === noteId && !v.released) {
        this.keyUp(v, ch);
      }
    }
  }

  /** @param {Voice} voice @param {Channel} ch */
  keyUp(voice, ch) {
    if (voice.released || voice.releasePending) return;
    // 停止中の曲からはペダル解除が届かない。再開用の制御状態は保持する。
    const sustain =
      ch.sustain && (!ch.timelineSustain || this.transport.playing || voice.noteId !== undefined);
    if (voice.sostenuto || sustain) voice.sustained = true;
    else this.pool.releaseKey(voice);
  }

  /** @param {number} channel @param {Channel} ch @param {boolean} down */
  sustain(channel, ch, down) {
    if (ch.sustain && !down) {
      for (const voice of this.renderer.controlledVoices()) {
        if (voice.channel === channel && voice.sustained && !voice.sostenuto) {
          voice.sustained = false;
          this.pool.releaseKey(voice);
        }
      }
    }
    ch.sustain = down;
  }

  /** @param {number} channel @param {Channel} ch @param {boolean} down */
  sostenuto(channel, ch, down) {
    if (ch.sostenuto === down) return;
    for (const voice of this.renderer.controlledVoices()) {
      if (voice.channel !== channel) continue;
      if (down) {
        if (!voice.released && !voice.releasePending && !voice.sustained) voice.sostenuto = true;
      } else if (voice.sostenuto) {
        voice.sostenuto = false;
        if (voice.sustained && !ch.sustain) {
          voice.sustained = false;
          this.pool.releaseKey(voice);
        }
      }
    }
    ch.sostenuto = down;
  }

  /** @param {number} channel @param {number} controller @param {number} value */
  controlChange(channel, controller, value, fromTimeline = false) {
    const ch = this.ports.performanceChannel(channel);
    if (!ch) return;
    const ccNum = controller & 0x7f;
    const v = value & 0x7f;
    this.pool.nextControlFrame = this.pool.frame;
    if (ccNum >= 124) return this.changeMode(channel, ccNum, v);
    if (setController(ch, ccNum, v) === "tuning") {
      for (const voice of this.renderer.controlledVoices()) {
        if (voice.channel === channel && !voice.tailChannel)
          voice.captureTuning(this.ports.tuningProgram(channel, ch));
      }
    }
    switch (ccNum) {
      case 37:
        // 同じポートの全チャンネルで共有し、CC121ではリセットしない。
        this.ports.portamentoLsbSeen[channel >>> 4] = 1;
        break;
      case 64:
        ch.timelineSustain = fromTimeline;
        this.sustain(channel, ch, v >= 64);
        break;
      case 65:
        if (v < 64) {
          if (!ch.lastNoteHeld) ch.lastNotePitch = -1;
          if (!ch.liveKeys.current) ch.liveKeys.lastPitch = -1;
          if (!ch.songKeys.current) ch.songKeys.lastPitch = -1;
        }
        break;
      case 66:
        this.sostenuto(channel, ch, v >= 64);
        break;
      case 68:
        if (v < 64 && !ch.mono) {
          ch.songKeys.keepLast();
          ch.liveKeys.keepLast();
        }
        break;
      case 84:
        ch.portamentoFromKey = v;
        break;
      case 120:
        clearKeys(ch);
        this.renderer.discardPausedChannel(channel);
        for (let i = this.pool.active.length - 1; i >= 0; i--) {
          if (this.pool.active[i].channel === channel) {
            this.pool.removeVoice(i);
          }
        }
        break;
      case 121: {
        for (const voice of this.renderer.controlledVoices()) {
          if (voice.channel !== channel) continue;
          voice.sostenuto = false;
          if (voice.sustained) {
            voice.sustained = false;
            this.pool.releaseKey(voice);
          }
        }
        this.ports.channels[channel] = resetChannelControllers(ch);
        break;
      }
      case 123:
        clearKeys(ch);
        for (const voice of this.renderer.controlledVoices()) {
          if (voice.channel === channel) this.keyUp(voice, ch);
        }
        break;
      default:
        break;
    }
  }

  /** @param {number} channel @param {number} value */
  pitchBend(channel, value) {
    const ch = this.ports.performanceChannel(channel);
    if (!ch) return;
    this.pool.nextControlFrame = this.pool.frame;
    ch.revision++;
    ch.pitchBend = Math.max(-8192, Math.min(8191, value));
  }

  /** @param {number} channel @param {number} pitch @param {number} value */
  polyPressure(channel, pitch, value) {
    const ch = this.ports.performanceChannel(channel);
    if (!ch) return;
    this.pool.nextControlFrame = this.pool.frame;
    ch.revision++;
    ch.keyPressure[pitch & 127] = Math.max(0, Math.min(127, value));
  }

  /** @param {number} channel @param {number} value */
  channelPressure(channel, value) {
    const ch = this.ports.performanceChannel(channel);
    if (!ch) return;
    this.pool.nextControlFrame = this.pool.frame;
    ch.revision++;
    ch.channelPressure = Math.max(0, Math.min(127, value));
  }

  /** @param {import("../../lib/audio/protocol").TimelineEvent} ev */
  dispatch(ev, silent = false) {
    switch (ev.type) {
      case "tuning":
        this.applyTuning(ev.port, ev.tuning);
        break;
      case "master":
        if (this.ports.masterControl(ev.port, ev.parameter, ev.value))
          this.pool.nextControlFrame = this.pool.frame;
        break;
      case "systemReset":
        this.systemReset(ev.port, ev.mode);
        break;
      case "part": {
        const ch = this.ports.performanceChannel(ev.channel);
        if (!ch) break;
        if (ev.parameter === "shift") ch.partShift = ev.value;
        else if (ev.parameter === "mono") {
          this.controlChange(ev.channel, 123, 0, true);
          ch.mono = Boolean(ev.value);
        } else if (ev.parameter === "randomPan") {
          setController(ch, 10, 64);
          ch.randomPan = true;
        }
        ch.revision++;
        this.pool.nextControlFrame = this.pool.frame;
        break;
      }
      case "partMode": {
        if (ev.resetControllers) this.controlChange(ev.channel, 121, 0, true);
        const ch = this.ports.channelState(ev.channel);
        if (ch) {
          ch.rhythm = ev.isDrum;
          ch.revision++;
        }
        break;
      }
      case "noteOn":
        this.noteOn(
          ev.channel,
          ev.pitch,
          ev.velocity,
          silent ? SILENT_VOICES : ev.voices,
          ev.noteId,
          ev.isDrum,
        );
        break;
      case "noteOff":
        this.noteOff(ev.channel, ev.pitch, ev.noteId);
        break;
      case "cc":
        this.controlChange(ev.channel, ev.controller, ev.value, true);
        break;
      case "pitchBend":
        this.pitchBend(ev.channel, ev.value);
        break;
      case "polyPressure":
        this.polyPressure(ev.channel, ev.pitch, ev.value);
        break;
      case "channelPressure":
        this.channelPressure(ev.channel, ev.value);
        break;
      default:
        break;
    }
  }
}
