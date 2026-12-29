import { midiChannelIndex, type MidiNote, type MidiSong } from "./types";

// 長く伸びる音があっても、表示時刻より前に全音が終わった区間は読み飛ばす。
export function noteWindow(song: MidiSong) {
  const notes: MidiNote[] = [];
  for (const event of song.sequence) if (event.type === "noteOn") notes.push(event.note);
  const group = 32;
  let base = 1;
  while (base * group < notes.length) base *= 2;
  const ends = new Float64Array(2 * base);
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i],
      slot = base + Math.floor(i / group);
    ends[slot] = Math.max(ends[slot], n.startTime + n.duration);
  }
  for (let i = base - 1; i > 0; i--) ends[i] = Math.max(ends[2 * i], ends[2 * i + 1]);
  return (from: number, to: number, draw: (note: MidiNote) => void) => {
    function visit(slot: number, left: number, right: number) {
      if (left >= notes.length || ends[slot] < from || notes[left].startTime > to) return;
      if (slot < base) {
        const mid = (left + right) / 2;
        visit(slot * 2, left, mid);
        visit(slot * 2 + 1, mid, right);
        return;
      }
      for (let i = left; i < right && i < notes.length; i++) {
        const note = notes[i];
        if (note.startTime > to) break;
        if (note.startTime + note.duration >= from) draw(note);
      }
    }
    visit(1, 0, base * group);
  };
}

function segment(events: readonly { time: number }[], time: number) {
  let lo = 0,
    hi = events.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (events[mid].time <= time) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

// 音色の表示はシーケンサーが実際にノートを開始する時点で切り替える。
export function channelPrograms(song: MidiSong) {
  const changes = [{ time: 0 }];
  const programs = new Map(
    song.initialChannels.map(({ channel, port, program, isDrum }) => [
      midiChannelIndex(channel, port),
      [{ time: 0, program, isDrum }],
    ]),
  );
  for (const event of song.sequence) {
    if (event.type !== "noteOn") continue;
    const { channel, port, isDrum } = event.note;
    const history = programs.get(midiChannelIndex(channel, port))!;
    const last = history[history.length - 1];
    if (last.program === event.program && last.isDrum === isDrum) continue;
    history.push({ time: event.time, program: event.program, isDrum });
    if (changes[changes.length - 1].time < event.time) changes.push({ time: event.time });
  }
  return {
    lastChange(time: number) {
      return changes[segment(changes, time)].time;
    },
    at(channel: number, time: number) {
      const history = programs.get(channel)!;
      return history[segment(history, time)];
    },
  };
}

export function measureLines(song: MidiSong) {
  const { tempos, timeSignatures } = song;
  const starts: number[] = [0];
  // SMPTEでも拍線は曲中のテンポに追従する。テンポ変更では拍の途中から続ける。
  for (let i = 1; i < tempos.length; i++) {
    const prev = tempos[i - 1];
    starts.push(starts[i - 1] + ((tempos[i].time - prev.time) * prev.bpm) / 60);
  }
  function quarters(time: number) {
    const i = segment(tempos, time),
      t = tempos[i];
    return starts[i] + ((time - t.time) * t.bpm) / 60;
  }
  function info(time: number) {
    const tempo = tempos[segment(tempos, time)],
      meter = timeSignatures[segment(timeSignatures, time)];
    return { bpm: tempo.bpm, numerator: meter.numerator, denominator: meter.denominator };
  }
  function visit(
    from: number,
    to: number,
    minimum: number,
    draw: (time: number, bar: boolean) => void,
  ) {
    let cursor = from;
    while (cursor < to) {
      const index = segment(timeSignatures, cursor);
      const signature = timeSignatures[index],
        end = timeSignatures[index + 1]?.time ?? Infinity;
      const unit = 4 / signature.denominator;
      const start = quarters(signature.time);
      const beat = Math.ceil((quarters(cursor) - start) / unit - 1e-7);
      const q = start + beat * unit;
      let lo = 0,
        hi = starts.length - 1;
      while (lo < hi) {
        const i = (lo + hi + 1) >>> 1;
        if (starts[i] <= q) lo = i;
        else hi = i - 1;
      }
      const tempo = tempos[lo];
      const instant = tempo.time + ((q - starts[lo]) * 60) / tempo.bpm;
      const at = instant >= end - 1e-8 ? end : instant;
      if (at > to) break;
      draw(at, at === end || beat % signature.numerator === 0);
      const next = Math.max(cursor, at) + minimum;
      if (next <= cursor) break;
      cursor = next;
    }
  }
  return { info, visit };
}
