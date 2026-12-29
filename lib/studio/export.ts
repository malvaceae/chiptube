import {
  createMidiSong,
  encodeSmf,
  midiChannelIndex,
  parseSmf,
  type MidiDocument,
  type MidiSong,
} from "@/lib/midi";
import { META_MIN_LENGTH } from "@/lib/midi/smf-format";
import { summarizeMidiUpload } from "@/lib/validation/schemas";
import {
  audibleStudioTracks,
  getTotalTicks,
  studioProjectToMidiSong,
  type StudioProject,
} from "./project";

export type StudioMidiTarget = "all" | "mix" | "publish";

type Notice =
  | "midiIncludeMuted"
  | "midiOmitMuted"
  | "midiPsg"
  | "midiCut"
  | "midiPairing"
  | "midiSplitTrack"
  | "midiAllPatterns"
  | "midiOnePattern"
  | "midiEmbeddedData";

function changesPairing(song: MidiSong, patternIndex?: number) {
  if (
    !song.diagnostics.unmatchedNoteOffs &&
    !song.tracks.some((t) => t.notes.some((n) => n.offIndex === null))
  ) {
    // 各ノートに明示的な離鍵があれば、同じ鍵の離鍵が押鍵ID順ならSMFのFIFOと一致する。
    const released = new Map<number, number>();
    for (const event of song.sequence) {
      if (event.type !== "noteOff") continue;
      const { note } = event;
      const key = midiChannelIndex(note.channel, note.port) * 128 + note.pitch;
      if (note.id < (released.get(key) ?? 0)) return true;
      released.set(key, note.id);
    }
    return false;
  }
  // 一斉離鍵、終端での補完や対応のない離鍵がある場合だけ、IDを外した結果と照合する。
  const output = createMidiSong(song.document, { patternIndex });
  return song.tracks.some((track, i) =>
    track.notes.some((note, j) => {
      const next = output.tracks[i].notes[j];
      return (
        note.offIndex !== next.offIndex ||
        note.offTrackIndex !== next.offTrackIndex ||
        note.durationTicks !== next.durationTicks
      );
    }),
  );
}

function containsExtraData(document: MidiDocument) {
  return (
    document.headerExtension?.length ||
    document.extraChunks?.length ||
    document.tracks.some((track) =>
      track.events.some(
        (event) =>
          event.type === "sysex" ||
          (event.type === "meta" &&
            event.data.length &&
            (event.metaType === 0x00 ||
              event.metaType === 0x7f ||
              event.data.length > (META_MIN_LENGTH[event.metaType] ?? 0))),
      ),
    )
  );
}

export function exportStudioMidi(project: StudioProject, target: StudioMidiTarget) {
  const { source, tracks } = project;
  const audible = audibleStudioTracks(tracks);
  const included = target === "all" ? tracks : audible;
  const song = studioProjectToMidiSong(project, target === "all" ? "all" : "mix");
  if (target === "publish") summarizeMidiUpload(song);
  const end = getTotalTicks(project);
  const notices: Notice[] = [];
  if (audible.length !== tracks.length)
    notices.push(target === "all" ? "midiIncludeMuted" : "midiOmitMuted");
  if (included.some((track) => track.synthMode === "psg")) notices.push("midiPsg");
  if (
    (source && end < source.durationTicks) ||
    included.some((track) => track.notes.some((n) => n.startTick + n.durationTicks > end))
  )
    notices.push("midiCut");
  if (changesPairing(song, source?.patternIndex)) notices.push("midiPairing");
  if (source?.document.format === 0 && song.format === 1) notices.push("midiSplitTrack");

  let document = song.document;
  if (source?.patternIndex !== undefined) {
    if (target === "publish") {
      // 投稿は単一の演奏。ほかのパターンや文書全体に属する拡張データを送らない。
      document = {
        format: 0,
        division: document.division,
        tracks: [document.tracks[source.patternIndex]],
      };
      notices.push("midiOnePattern");
    } else if (document.tracks.length > 1) notices.push("midiAllPatterns");
  }
  if (target === "publish" && containsExtraData(document)) notices.push("midiEmbeddedData");
  return { bytes: encodeSmf(document), notices };
}

export function prepareStudioUpload(project: StudioProject) {
  const { bytes, notices } = exportStudioMidi(project, "publish");
  const summary = summarizeMidiUpload(parseSmf(bytes));
  return { file: new Blob([bytes], { type: "audio/midi" }), summary, notices };
}
