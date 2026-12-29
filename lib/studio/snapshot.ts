import { z } from "zod";
import {
  GM_DRUM_CHANNEL,
  channelColorIndex,
  createMidiSong,
  encodeSmf,
  midiChannelIndex,
  parseSmfDocument,
  type MidiDocument,
  type MidiNote,
} from "@/lib/midi";
import { getTotalTicks, type StudioNote, type StudioProject } from "./project";
import { importSong, sourceNoteId } from "./source";

const id = z.string().min(1);
const byte = z.int().min(0).max(127);
const tick = z.int().nonnegative();
const noteSchema = z.object({
  id,
  pitch: byte,
  startTick: tick,
  durationTicks: tick,
  velocity: byte.min(1),
  releaseVelocity: byte.optional(),
});
const runSchema = z.object({ from: tick, count: z.int().positive() });
type Run = z.infer<typeof runSchema>;

const trackSchema = z.object({
  id,
  name: z.string(),
  port: z.int().min(0).max(255),
  channel: z.int().min(0).max(15),
  isDrum: z.boolean(),
  synthMode: z.enum(["sf2", "psg"]),
  bank: z.int().min(0).max(16383),
  program: byte,
  psgWaveform: z.enum(["pulse50", "pulse25", "pulse125", "triangle", "noise"]),
  volume: byte,
  pan: byte,
  muted: z.boolean(),
  solo: z.boolean(),
  colorIndex: z.int().nonnegative(),
  notes: z.array(z.union([noteSchema, runSchema])),
});
const snapshotSchema = z.object({
  id,
  title: z.string(),
  updatedAt: tick,
  bpm: z
    .number()
    .min(60_000_000 / 0xffffff)
    .max(60_000_000),
  beatsPerBar: z.int().min(1).max(255),
  beatUnit: z
    .number()
    .positive()
    .refine((n) => Number.isInteger(Math.log2(n)) && n <= 2 ** 255),
  ppq: z.int().min(1).max(0x7fff),
  bars: z.int().positive(),
  gridDivision: z.literal([4, 8, 16]),
  tracks: z.array(trackSchema).min(1).max(4096),
  source: z
    .object({
      bytes: z.instanceof(Uint8Array),
      patternIndex: tick.optional(),
    })
    .optional(),
});
type Snapshot = z.infer<typeof snapshotSchema>;

const encoded = new WeakMap<MidiDocument, Uint8Array<ArrayBuffer>>();

// 取り込み時の順序を保った未編集ノートは、元のパート内の連続区間として記録する。
function pack(notes: StudioNote[], original: MidiNote[]): (StudioNote | Run)[] {
  const result: (StudioNote | Run)[] = [];
  let index = 0;
  let run: Run | undefined;
  for (const note of notes) {
    while (index < original.length && sourceNoteId(original[index]) !== note.id) index++;
    const before = original[index];
    if (
      before &&
      note.startTick === before.startTick &&
      note.durationTicks === before.durationTicks &&
      note.pitch === before.pitch &&
      note.releaseVelocity === undefined &&
      note.velocity === before.velocity
    ) {
      if (run && run.from + run.count === index) run.count++;
      else {
        run = { from: index, count: 1 };
        result.push(run);
      }
    } else {
      run = undefined;
      result.push(note);
    }
    if (before) index++;
  }
  return result;
}

export function snapshotProject(project: StudioProject): Snapshot {
  const { source, tracks, ...fields } = project;
  if (!source) return { ...fields, tracks };
  let bytes = encoded.get(source.document);
  if (!bytes) {
    bytes = encodeSmf(source.document);
    encoded.set(source.document, bytes);
  }
  return {
    ...fields,
    source: { bytes, patternIndex: source.patternIndex },
    tracks: tracks.map((track) => {
      const part = source.parts.get(track.id);
      return part ? { ...track, notes: pack(track.notes, part.notes) } : track;
    }),
  };
}

function unpack(entries: (StudioNote | Run)[], original: StudioNote[] | undefined) {
  const result: StudioNote[] = [];
  let end = 0;
  for (const entry of entries) {
    if ("id" in entry) {
      result.push(entry);
      continue;
    }
    if (!original || entry.from < end || entry.from + entry.count > original.length)
      throw new Error("Invalid Studio note range.");
    end = entry.from + entry.count;
    for (let i = entry.from; i < end; i++) result.push(original[i]);
  }
  if (new Set(result.map((n) => n.id)).size !== result.length)
    throw new Error("Duplicate Studio note.");
  return result;
}

export function restoreProject(value: unknown): StudioProject {
  const { source, tracks, ...fields } = snapshotSchema.parse(value);
  if (
    new Set(tracks.map((t) => t.id)).size !== tracks.length ||
    new Set(tracks.map((t) => midiChannelIndex(t.channel, t.port))).size !== tracks.length
  )
    throw new Error("Duplicate Studio track or channel.");
  let imported: StudioProject | undefined;
  if (source) {
    const doc = parseSmfDocument(source.bytes);
    const song = createMidiSong(doc, { patternIndex: source.patternIndex });
    imported = importSong(song, fields.id, fields.title);
    if (
      imported.ppq !== fields.ppq ||
      imported.beatUnit !== fields.beatUnit ||
      imported.beatsPerBar !== fields.beatsPerBar
    )
      throw new Error("Studio timing differs from the source.");
    encoded.set(doc, source.bytes);
  }
  const byId = new Map(imported?.tracks.map((t) => [t.id, t.notes]));
  const project: StudioProject = {
    ...fields,
    ...(imported && { source: imported.source }),
    tracks: tracks.map((t) => ({
      ...t,
      colorIndex: channelColorIndex(t.channel, t.isDrum),
      notes: unpack(t.notes, byId.get(t.id)),
    })),
  };
  if (!Number.isSafeInteger(getTotalTicks(project))) throw new Error("Invalid Studio draft.");
  return project;
}

export function migrateLegacyProject(value: unknown): StudioProject {
  const legacy = z
    .object({
      beatUnit: z.number().optional(),
      tracks: z.array(z.looseObject({ channel: z.number() })),
      source: z
        .object({
          document: z.custom<MidiDocument>(
            (value) =>
              typeof value === "object" &&
              value !== null &&
              "tracks" in value &&
              Array.isArray(value.tracks),
          ),
          patternIndex: tick.optional(),
        })
        .optional(),
    })
    .loose()
    .parse(value);
  const { source, ...fields } = legacy;
  return restoreProject({
    ...fields,
    ...(source && {
      source: { bytes: encodeSmf(source.document), patternIndex: source.patternIndex },
    }),
    beatUnit: legacy.beatUnit ?? 4,
    tracks: legacy.tracks.map((track) => ({
      port: 0,
      bank: 0,
      isDrum: track.channel === GM_DRUM_CHANNEL,
      ...track,
    })),
  });
}
