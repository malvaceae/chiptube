import { tuneIdFromQuery } from "../tune-url";
import type { StudioDraft, StudioLibrary } from "./storage";

export interface WorkspaceDrafts extends StudioLibrary {
  recovery?: StudioDraft;
}

interface EditPosition {
  activeTrackId: string;
  selectedNoteIds: ReadonlySet<string>;
  tick: number;
  viewerId: string | null;
  imported?: { tuneId: string; historyKey: string };
}

export interface StudioEntry {
  initialTuneId: string | null;
  historyKey?: string;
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
  historyKey?: string,
): StudioEntry {
  const previous = lastPosition;
  lastPosition = null;
  if (pathname !== "/studio") return { initialTuneId: null };
  // 履歴で戻ると保存後にURLから外した作品IDがNext.jsのページ引数に残ることがある。
  const initialTuneId = tuneIdFromQuery(searchParams.getAll("v"));
  const entry: StudioEntry = { initialTuneId };
  if (searchParams.has("v")) {
    if (!initialTuneId || !historyKey) return entry;
    entry.historyKey = historyKey;
    // 離脱時の初回保存では、元の履歴項目にだけ作品IDが残る。同じ作品への新しいリンクとは区別する。
    const imported = previous?.position.imported;
    if (imported?.historyKey !== historyKey || imported.tuneId !== initialTuneId) return entry;
  }
  if (
    previous &&
    library &&
    !searchParams.has("resume") &&
    (library.recovery === previous.draft || previous.draft.matches(library))
  )
    entry.initialPosition = previous.position;
  return entry;
}
