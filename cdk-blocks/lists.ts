import { ApiError } from "aws-cdk-blocks";
import { sql } from "kysely";
import {
  normalizeTagSlug,
  type PageInput,
  type PageCursor,
  type TuneSort,
} from "../lib/validation/schemas";
import { toIsoString, type TuneCommentItem, type TuneListItem } from "./api";
import { tuneQuery, hydrateTunes } from "./catalog";
import type { AppDatabase } from "./db";

interface BrowseOptions extends PageInput {
  query?: string;
  tag?: string;
  sort: TuneSort;
}

type Library = { kind: "owned" | "liked" | "author"; userId: string };

export interface Page<T> {
  items: T[];
  next: PageCursor | null;
  total: number | null;
}

function position(id: string, at: string): PageCursor {
  // PostgreSQLの秒未満6桁をDateのミリ秒に丸めると境界の行を飛ばす。
  return { id, at: at.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00") };
}

function invalidCursor(): never {
  throw new ApiError("Invalid cursor for this order", 400);
}

export async function listTunes(
  db: AppDatabase,
  input: BrowseOptions,
  library?: Library,
): Promise<Page<TuneListItem>> {
  let query = tuneQuery(db);
  if (library?.kind !== "owned") query = query.where("tunes.status", "=", "published");
  if (library?.kind === "liked") {
    query = query
      .innerJoin("tune_likes", "tune_likes.tune_id", "tunes.id")
      .where("tune_likes.user_id", "=", library.userId);
  } else if (library) query = query.where("tunes.user_id", "=", library.userId);
  if (input.tag) {
    const slug = normalizeTagSlug(input.tag);
    if (!slug) return { items: [], next: null, total: library ? 0 : null };
    const tagged = db
      .selectFrom("tune_tags")
      .innerJoin("tags", "tags.id", "tune_tags.tag_id")
      .select("tune_tags.tune_id")
      .where("tags.slug", "=", slug);
    query = query.where("tunes.id", "in", tagged);
  }
  if (input.query) {
    const pattern = "%" + input.query.replace(/[\\%_]/g, "\\$&") + "%";
    query = query.where((eb) =>
      eb.or([eb("tunes.title", "ilike", pattern), eb("tunes.description", "ilike", pattern)]),
    );
  }
  const all = query;
  const { cursor, limit, sort } = input;
  const at =
    library?.kind === "liked"
      ? sql<Date>`tune_likes.created_at`
      : library?.kind === "owned"
        ? sql<Date>`tunes.created_at`
        : sql<Date>`coalesce(tunes.published_at,tunes.created_at)`;
  if (sort === "popular") {
    if (cursor) {
      if (!("likes" in cursor)) invalidCursor();
      query = query.where((eb) =>
        eb.or([
          eb("tunes.like_count", "<", cursor.likes),
          eb.and([
            eb("tunes.like_count", "=", cursor.likes),
            eb("tunes.play_count", "<", cursor.plays),
          ]),
          eb.and([
            eb("tunes.like_count", "=", cursor.likes),
            eb("tunes.play_count", "=", cursor.plays),
            eb("tunes.id", "<", cursor.id),
          ]),
        ]),
      );
    }
    query = query.orderBy("tunes.like_count", "desc").orderBy("tunes.play_count", "desc");
  } else {
    if (cursor) {
      if (!("at" in cursor)) invalidCursor();
      const value = sql<Date>`cast(${cursor.at} as timestamptz)`;
      query = query.where((eb) =>
        eb.or([eb(at, "<", value), eb.and([eb(at, "=", value), eb("tunes.id", "<", cursor.id)])]),
      );
    }
    query = query.orderBy(at, "desc");
  }
  const [rows, count] = await Promise.all([
    query
      .select(sql<string>`cast(${at} as text)`.as("ordered_at"))
      .orderBy("tunes.id", "desc")
      .limit(limit + 1)
      .execute(),
    library
      ? all
          .clearSelect()
          .select((eb) => eb.fn.countAll().as("count"))
          .executeTakeFirstOrThrow()
      : null,
  ]);
  const last = rows.length > limit ? rows[limit - 1] : undefined;
  const next = !last
    ? null
    : sort === "popular"
      ? { id: last.id, likes: Number(last.like_count), plays: Number(last.play_count) }
      : position(last.id, last.ordered_at);
  return {
    items: await hydrateTunes(db, rows.slice(0, limit)),
    next,
    total: count ? Number(count.count) : null,
  };
}

export async function relatedTunes(db: AppDatabase, id: string, limit: number) {
  const current = tuneQuery(db)
    .clearSelect()
    .select("tunes.id")
    .where("tunes.id", "=", id)
    .where("tunes.status", "=", "published");
  const tags = db.selectFrom("tune_tags").select("tag_id").where("tune_id", "in", current);
  const matches = db.selectFrom("tune_tags").select("tune_id").where("tag_id", "in", tags);
  const candidates = tuneQuery(db)
    .where("tunes.status", "=", "published")
    .where("tunes.id", "!=", id)
    .where((eb) => eb.exists(current));
  const rows = await candidates
    .where("tunes.id", "in", matches)
    .orderBy("tunes.like_count", "desc")
    .orderBy("tunes.id", "desc")
    .limit(limit)
    .execute();
  if (rows.length < limit) {
    let more = candidates;
    if (rows.length)
      more = more.where(
        "tunes.id",
        "not in",
        rows.map((r) => r.id),
      );
    rows.push(
      ...(await more
        .orderBy("tunes.published_at", "desc")
        .orderBy("tunes.id", "desc")
        .limit(limit - rows.length)
        .execute()),
    );
  }
  return hydrateTunes(db, rows);
}

export async function listComments(
  db: AppDatabase,
  tuneId: string,
  viewer: string | undefined,
  { cursor, limit }: PageInput,
): Promise<Page<TuneCommentItem>> {
  const visible = tuneQuery(db)
    .clearSelect()
    .select("tunes.id")
    .where("tunes.id", "=", tuneId)
    .where((eb) =>
      viewer
        ? eb.or([eb("tunes.status", "=", "published"), eb("tunes.user_id", "=", viewer)])
        : eb("tunes.status", "=", "published"),
    );
  const all = db
    .selectFrom("tune_comments as c")
    .innerJoin("users as u", "u.id", "c.user_id")
    .where("u.deleting_at", "is", null)
    .where("c.deleted_at", "is", null)
    .where("c.tune_id", "in", visible);
  let query = all;
  if (cursor) {
    if (!("at" in cursor)) invalidCursor();
    const value = sql<Date>`cast(${cursor.at} as timestamptz)`;
    query = query.where((eb) =>
      eb.or([
        eb("c.created_at", ">", value),
        eb.and([eb("c.created_at", "=", value), eb("c.id", ">", cursor.id)]),
      ]),
    );
  }
  const [rows, count] = await Promise.all([
    query
      .select([
        "c.id",
        "c.body",
        "c.created_at",
        "u.id as user_id",
        "u.username",
        "u.display_name",
        sql<string>`cast(c.created_at as text)`.as("ordered_at"),
      ])
      .orderBy("c.created_at", "asc")
      .orderBy("c.id", "asc")
      .limit(limit + 1)
      .execute(),
    all.select((eb) => eb.fn.countAll().as("count")).executeTakeFirstOrThrow(),
  ]);
  const last = rows.length > limit ? rows[limit - 1] : undefined;
  return {
    total: Number(count.count),
    next: last ? position(last.id, last.ordered_at) : null,
    items: rows.slice(0, limit).map((row) => ({
      id: row.id,
      tuneId,
      body: row.body,
      author: { id: row.user_id, username: row.username, displayName: row.display_name },
      createdAt: toIsoString(row.created_at)!,
    })),
  };
}
