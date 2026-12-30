import type { StudioDraft, StudioLibrary } from "./storage";

export interface WorkspaceDrafts extends StudioLibrary {
  recovery?: StudioDraft;
}

interface EditPosition {
  activeTrackId: string;
  selectedNoteId: string | null;
  tick: number;
  viewerId: string | null;
}

export interface StudioEntry {
  initialTuneId: string | null;
  initialPosition?: EditPosition;
}

let lastPosition: { draft: StudioDraft; position: EditPosition } | null = null;

export function rememberStudioPosition(draft: StudioDraft, position: EditPosition | null) {
  // 離脱時に最初の押鍵が確定したりコピー先が変わったりするため、保存版は復元時に照合する。
  lastPosition = position && { draft, position };
}

export function takeStudioEntry(
  { pathname, searchParams }: URL,
  library: WorkspaceDrafts | null,
): StudioEntry {
  const previous = lastPosition;
  lastPosition = null;
  if (pathname !== "/studio") return { initialTuneId: null };
  // 履歴で戻ると保存後にURLから外したtuneがNext.jsのページ引数に残ることがある。
  const tunes = searchParams.getAll("tune");
  if (tunes.length) return { initialTuneId: tunes.length === 1 ? tunes[0].trim() || null : null };
  if (
    previous &&
    library &&
    !searchParams.has("resume") &&
    (library.recovery === previous.draft || previous.draft.matches(library))
  )
    return { initialTuneId: null, initialPosition: previous.position };
  return { initialTuneId: null };
}
