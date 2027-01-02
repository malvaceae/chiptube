import { ApiError } from "aws-cdk-blocks";
import { sql } from "kysely";
import {
  tagSlugs,
  type ListTunesInput,
  type PageInput,
  type PageCursor,
  type RelatedCursor,
} from "../lib/validation/schemas";
import { relatedWords } from "../lib/related-words";
import { toIsoString, type TuneCommentItem, type TuneListItem } from "./api";
import { tuneQuery, hydrateTunes, readableTune } from "./catalog";
import type { MediaFiles } from "./files";
import type { AppDatabase } from "./db";

type Library = { kind: "owned" | "liked" | "author"; userId: string };

export interface Page<T> {
  items: T[];
  next: PageCursor | null;
  total: number | null;
}

function position(id: string, at: string) {
  // PostgreSQLの秒未満6桁をDateのミリ秒に丸めると境界の行を飛ばす。
  return { id, at: at.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00") };
}

function invalidCursor(): never {
  throw new ApiError("Invalid cursor for this order", 400);
}

export async function listTunes(
  db: AppDatabase,
  files: MediaFiles,
  input: ListTunesInput,
  library?: Library,
): Promise<Page<TuneListItem>> {
  let query = tuneQuery(db);
  if (library?.kind !== "owned") query = query.where("tunes.status", "=", "published");
  if (library?.kind === "liked") {
    query = query
      .innerJoin("tune_likes", "tune_likes.tune_id", "tunes.id")
      .where("tune_likes.user_id", "=", library.userId);
  } else if (library) query = query.where("tunes.user_id", "=", library.userId);
  if (input.tags?.length) {
    const slugs = tagSlugs(input.tags);
    let tagged = db
      .selectFrom("tune_tags")
      .innerJoin("tags", "tags.id", "tune_tags.tag_id")
      .select("tune_tags.tune_id")
      .where("tags.slug", "in", slugs);
    if (slugs.length > 1) {
      // slugと作品・タグの組はそれぞれ一意なので、一致行数で全タグの有無を判定できる。
      tagged = tagged
        .groupBy("tune_tags.tune_id")
        .having((eb) => eb.fn.countAll(), "=", slugs.length);
    }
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
    sort === "latest" && library?.kind === "liked"
      ? sql<Date>`tune_likes.created_at`
      : sort === "latest" && library?.kind === "owned"
        ? sql<Date>`tunes.created_at`
        : sql<Date>`tunes.published_at`;
  if (cursor) {
    const hasLikes = "likes" in cursor;
    if (hasLikes !== (sort === "popular")) invalidCursor();
    const value = sql<Date>`cast(${cursor.at} as timestamptz)`;
    query = query.where((eb) => {
      const older = eb.or([
        eb(at, "<", value),
        eb.and([eb(at, "=", value), eb("tunes.id", "<", cursor.id)]),
      ]);
      if (!hasLikes) return older;
      return eb.or([
        eb("tunes.like_count", "<", cursor.likes),
        eb.and([eb("tunes.like_count", "=", cursor.likes), older]),
      ]);
    });
  }
  if (sort === "popular") query = query.orderBy("tunes.like_count", "desc");
  const [rows, count] = await Promise.all([
    query
      .select(sql<string>`cast(${at} as text)`.as("ordered_at"))
      .orderBy(at, "desc")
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
      ? { ...position(last.id, last.ordered_at), likes: Number(last.like_count) }
      : position(last.id, last.ordered_at);
  return {
    items: await hydrateTunes(
      db,
      rows.slice(0, limit),
      library?.kind === "owned" ? library.userId : undefined,
      library?.kind === "owned" ? undefined : files,
    ),
    next,
    total: count ? Number(count.count) : null,
  };
}

export async function relatedTunes(
  db: AppDatabase,
  id: string,
  { cursor, limit }: { cursor?: RelatedCursor; limit: number },
): Promise<Page<TuneListItem>> {
  const published = tuneQuery(db).where("tunes.status", "=", "published");
  const current = await published.where("tunes.id", "=", id).executeTakeFirst();
  if (!current) return { items: [], next: null, total: null };
  const tags = db.selectFrom("tune_tags").select("tag_id").where("tune_id", "=", id);
  const matches = db.selectFrom("tune_tags").select("tune_id").where("tag_id", "in", tags);
  const words = relatedWords(current.title, current.description).map(({ word, latin }) => {
    // 日本語は分かち書きしないため部分一致にする。語は文字と数字だけでできている。
    const operator = latin ? sql`~*` : sql`ilike`;
    const pattern = latin ? `(^|[^a-z0-9])${word}(s|es)?($|[^a-z0-9])` : `%${word}%`;
    return sql<number>`case when tunes.title ${operator} ${pattern} or tunes.description ${operator} ${pattern} then 1 else 0 end`;
  });
  const score = words.length ? sql<number>`(${sql.join(words, sql` + `)})` : sql<number>`0`;
  const tagged = sql<boolean>`tunes.id in ${matches}`;
  const ranked = published
    .where("tunes.id", "!=", id)
    .select([
      // 0は共通タグ、1は共通の語、2はそれ以外の新着。
      sql<number>`case when ${tagged} then 0 when ${score} > 0 then 1 else 2 end`.as("tier"),
      sql<string>`case when ${tagged} then tunes.like_count else ${score} end`.as("rank"),
      sql<string>`cast(tunes.published_at as text)`.as("ordered_at"),
    ])
    .as("related");
  let query = db.selectFrom(ranked).selectAll();
  if (cursor) {
    const rank = String(cursor.rank);
    const value = sql<Date>`cast(${cursor.at} as timestamptz)`;
    query = query.where((eb) => {
      const older = eb.or([
        eb("published_at", "<", value),
        eb.and([eb("published_at", "=", value), eb("id", "<", cursor.id)]),
      ]);
      const lower = eb.or([eb("rank", "<", rank), eb.and([eb("rank", "=", rank), older])]);
      return eb.or([eb("tier", ">", cursor.tier), eb.and([eb("tier", "=", cursor.tier), lower])]);
    });
  }
  const rows = await query
    .orderBy("tier")
    .orderBy("rank", "desc")
    .orderBy("published_at", "desc")
    .orderBy("id", "desc")
    .limit(limit + 1)
    .execute();
  const last = rows.length > limit ? rows[limit - 1] : undefined;
  const next: RelatedCursor | null = last
    ? { ...position(last.id, last.ordered_at), tier: Number(last.tier), rank: Number(last.rank) }
    : null;
  return {
    items: await hydrateTunes(db, rows.slice(0, limit)),
    next,
    total: null,
  };
}

export async function listComments(
  db: AppDatabase,
  tuneId: string,
  viewer: string | undefined,
  { cursor, limit }: PageInput,
): Promise<Page<TuneCommentItem>> {
  const visible = readableTune(db, tuneId, viewer).clearSelect().select("tunes.id");
  const all = db
    .selectFrom("tune_comments as c")
    .innerJoin("users as u", "u.id", "c.user_id")
    .where("u.deleting_at", "is", null)
    .where("c.deleted_at", "is", null)
    .where("c.tune_id", "in", visible);
  let query = all;
  if (cursor) {
    if ("likes" in cursor) invalidCursor();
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
