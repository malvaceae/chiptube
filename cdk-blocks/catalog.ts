import type { InferResult } from "kysely";
import type { PianoRollNotePreview } from "../lib/midi";
import { toIsoString, type TuneListItem, type TuneTagItem } from "./api";
import type { AppDatabase } from "./db";
import { avatarUrl } from "./avatar";
import { checkMidiKey, type MediaFiles } from "./files";

export function tuneQuery(db: AppDatabase) {
  return db
    .selectFrom("tunes")
    .innerJoin("users", "users.id", "tunes.user_id")
    .where("users.deleting_at", "is", null)
    .where("tunes.status", "in", ["published", "draft"])
    .select([
      "tunes.id",
      "tunes.title",
      "tunes.description",
      "tunes.status",
      "tunes.duration_ms",
      "tunes.bpm",
      "tunes.play_count",
      "tunes.like_count",
      "tunes.comment_count",
      "tunes.thumbnail_json",
      "tunes.published_at",
      "tunes.created_at",
      "users.id as author_id",
      "users.username as author_username",
      "users.avatar_key as author_avatar_key",
      "users.display_name as author_display_name",
    ]);
}

function safeParseThumbnail(raw: string): PianoRollNotePreview[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PianoRollNotePreview[]) : [];
  } catch {
    return [];
  }
}

async function loadTagsByTuneIds(
  kysely: AppDatabase,
  tuneIds: string[],
  visibleDrafts: string[],
): Promise<Map<string, TuneTagItem[]>> {
  const map = new Map<string, TuneTagItem[]>();
  if (tuneIds.length === 0) return map;

  let query = kysely
    .selectFrom("tune_tags")
    .innerJoin("tags", "tags.id", "tune_tags.tag_id")
    .innerJoin("tunes", "tunes.id", "tune_tags.tune_id")
    .innerJoin("users", "users.id", "tunes.user_id")
    .where("users.deleting_at", "is", null)
    .select(["tune_tags.tune_id", "tags.slug", "tune_tags.display_name"])
    .orderBy("tune_tags.position")
    .orderBy("tags.slug")
    .where("tune_tags.tune_id", "in", tuneIds);
  // 一覧を読んだ後で下書きに変更された作品から非公開のタグを拾わない。
  query = visibleDrafts.length
    ? query.where((eb) =>
        eb.or([
          eb("tunes.status", "=", "published"),
          eb.and([eb("tunes.status", "=", "draft"), eb("tunes.id", "in", visibleDrafts)]),
        ]),
      )
    : query.where("tunes.status", "=", "published");
  const rows = await query.execute();

  for (const row of rows) {
    const list = map.get(row.tune_id) ?? [];
    list.push({ slug: row.slug, name: row.display_name });
    map.set(row.tune_id, list);
  }
  return map;
}

export async function hydrateTunes(
  db: AppDatabase,
  rows: InferResult<ReturnType<typeof tuneQuery>>,
  viewer?: string,
  files?: MediaFiles,
): Promise<TuneListItem[]> {
  const tagMap = await loadTagsByTuneIds(
    db,
    rows.map((r) => r.id),
    rows.filter((r) => r.status === "draft").map((r) => r.id),
  );

  const avatars = new Map<string, string>();
  if (files) {
    const keys = new Set(rows.map((row) => row.author_avatar_key));
    await Promise.all(
      Array.from(keys, async (key) => {
        if (!key) return;
        const url = await avatarUrl(files, key);
        if (url) avatars.set(key, url);
      }),
    );
  }
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    description: row.description,
    status: row.status === "published" ? "published" : "draft",
    durationMs: Number(row.duration_ms),
    bpm: Number(row.bpm),
    playCount: Number(row.play_count),
    likeCount: Number(row.like_count),
    commentCount: Number(row.comment_count),
    thumbnail: safeParseThumbnail(row.thumbnail_json),
    tags: tagMap.get(row.id) ?? [],
    author: {
      id: row.author_id,
      username: row.author_username,
      ...(row.author_avatar_key && files ? { avatar: avatars.get(row.author_avatar_key) } : {}),
      displayName: row.author_display_name,
    },
    publishedAt: toIsoString(row.published_at),
    ...(viewer === row.author_id ? { createdAt: toIsoString(row.created_at)! } : {}),
  }));
}

export function readableTune(db: AppDatabase, id: string, viewer?: string) {
  return tuneQuery(db)
    .where("tunes.id", "=", id)
    .where((eb) =>
      viewer
        ? eb.or([eb("tunes.status", "=", "published"), eb("tunes.user_id", "=", viewer)])
        : eb("tunes.status", "=", "published"),
    );
}

export async function describeTune(
  db: AppDatabase,
  files: MediaFiles,
  id: string,
  viewer?: string,
) {
  const row = await readableTune(db, id, viewer).executeTakeFirst();
  if (!row) return null;
  // 下書きの内容や原本の署名付きURLをページのHTML・メタデータに含めない。
  return {
    tune: row.status === "published" ? (await hydrateTunes(db, [row], undefined, files))[0] : null,
  };
}

function tuneWithLike(db: AppDatabase, id: string, viewer: string) {
  return readableTune(db, id, viewer).leftJoin("tune_likes", (join) =>
    join.onRef("tune_likes.tune_id", "=", "tunes.id").on("tune_likes.user_id", "=", viewer),
  );
}

export async function likedByMe(db: AppDatabase, id: string, viewer: string) {
  const row = await tuneWithLike(db, id, viewer)
    .clearSelect()
    .select("tune_likes.tune_id")
    .executeTakeFirst();
  return row ? row.tune_id !== null : null;
}

export async function openTune(db: AppDatabase, files: MediaFiles, id: string, viewer?: string) {
  const query = viewer
    ? tuneWithLike(db, id, viewer).select("tune_likes.tune_id as likedId")
    : readableTune(db, id);
  const row = await query.select("tunes.midi_file_key").executeTakeFirst();
  if (!row) return null;
  const key = checkMidiKey(row.midi_file_key);
  const [[tune], midiFileHandle] = await Promise.all([
    hydrateTunes(db, [row], viewer, files),
    files.getFileHandle(key, { expiresIn: 60 }),
  ]);
  return {
    tune,
    likedByMe: "likedId" in row && row.likedId !== null,
    isOwner: viewer === row.author_id,
    midiFileHandle,
  };
}

export async function downloadTune(
  db: AppDatabase,
  files: MediaFiles,
  id: string,
  viewer?: string,
) {
  const row = await readableTune(db, id, viewer)
    .clearSelect()
    .select("tunes.midi_file_key")
    .executeTakeFirst();
  return row ? files.getFileHandle(checkMidiKey(row.midi_file_key), { expiresIn: 60 }) : null;
}
