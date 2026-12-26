import { randomBytes } from "node:crypto";
import {
  ApiError,
  ApiNamespace,
  Auth,
  Database,
  DatabaseErrors,
  FileBucket,
  Scope,
  Secret,
  getDeploymentType,
  isBlocksError,
  sql,
  stubIdp,
  type AuthenticatedUser,
  type BlocksContext,
} from "aws-cdk-blocks";
import {
  DEFAULT_SMF_LIMITS,
  SmfParseError,
  extractPianoRollThumbnail,
  parseSmf,
  type PianoRollNotePreview,
} from "../lib/midi";
import {
  ALLOWED_MIDI_CONTENT_TYPES,
  MAX_PAGE_LIMIT,
  addCommentInputSchema,
  createTuneInputSchema,
  listTunesInputSchema,
  normalizeTagSlug,
  requestUploadInputSchema,
  sanitizeUsername,
  summarizeMidiUpload,
  updateProfileInputSchema,
  updateTuneInputSchema,
  type TuneStatus,
} from "../lib/validation/schemas";
import { createKysely } from "./db";

const scope = new Scope("chiptube");

const isProduction = getDeploymentType() === "production";
const googleClientSecret = new Secret(scope, "google-oauth-client-secret");

const auth = new Auth(scope, "auth", {
  store: "builtin",
  providers: {
    google: isProduction
      ? {
          type: "oidc",
          issuer: "https://accounts.google.com",
          clientId: process.env.GOOGLE_OAUTH_CLIENT_ID ?? "",
          clientSecret: googleClientSecret,
        }
      : stubIdp({
          users: [
            {
              sub: "demo-composer",
              email: "composer@example.com",
              name: "Demo Composer",
              extra: { email_verified: true },
            },
            {
              sub: "demo-listener",
              email: "listener@example.com",
              name: "Demo Listener",
              extra: { email_verified: true },
            },
          ],
        }),
  },
});

export const authApi = auth.createApi();

const db = new Database(scope, "db");
const kysely = createKysely(db);

const uploadOrigins = isProduction
  ? ["https://chiptu.be"]
  : [
      "http://localhost:3000",
      "http://127.0.0.1:3000",
      "https://*.execute-api.ap-northeast-1.amazonaws.com",
      ...(process.env.ALLOWED_UPLOAD_ORIGIN ? [process.env.ALLOWED_UPLOAD_ORIGIN] : []),
    ];

const midiFiles = new FileBucket(scope, "midi-files", {
  maxUploadBytes: DEFAULT_SMF_LIMITS.maxBytes,
  allowedContentTypes: [...ALLOWED_MIDI_CONTENT_TYPES],
  corsRules: [
    {
      allowedOrigins: uploadOrigins,
      allowedMethods: ["GET", "PUT", "HEAD"],
      allowedHeaders: ["*"],
      maxAge: 3600,
    },
    {
      allowedOrigins: ["*"],
      allowedMethods: ["GET", "HEAD"],
      maxAge: 3600,
    },
  ],
});

function generateId(byteLength = 9): string {
  return randomBytes(byteLength).toString("base64url");
}

function parseOrThrow<T>(
  schema: {
    safeParse(
      input: unknown,
    ): { success: true; data: T } | { success: false; error: { issues: { message: string }[] } };
  },
  input: unknown,
): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new ApiError(result.error.issues[0]?.message ?? "Invalid input", 400);
  }
  return result.data;
}

function safeParseThumbnail(raw: string): PianoRollNotePreview[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PianoRollNotePreview[]) : [];
  } catch {
    return [];
  }
}

function toIsoString(value: Date | string | null): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export interface UserProfile {
  id: string;
  username: string;
  displayName: string;
  bio: string;
  createdAt: string;
}

export interface TuneAuthor {
  id: string;
  username: string;
  displayName: string;
}

export interface TuneTagItem {
  slug: string;
  name: string;
}

export interface PopularTagItem extends TuneTagItem {
  count: number;
}

export interface TuneListItem {
  id: string;
  title: string;
  description: string;
  status: TuneStatus;
  durationMs: number;
  bpm: number;
  trackCount: number;
  noteCount: number;
  playCount: number;
  likeCount: number;
  commentCount: number;
  thumbnail: PianoRollNotePreview[];
  tags: TuneTagItem[];
  author: TuneAuthor;
  publishedAt: string | null;
  createdAt: string;
}

export interface TuneCommentItem {
  id: string;
  tuneId: string;
  body: string;
  author: TuneAuthor;
  createdAt: string;
}

function extractVerifiedEmail(authUser: AuthenticatedUser): {
  email: string | null;
  verified: boolean;
} {
  const claimEmail = typeof authUser.claims?.email === "string" ? authUser.claims.email : null;
  const attrEmail =
    typeof authUser.attributes.email === "string" ? authUser.attributes.email : null;
  const rawEmail = (claimEmail ?? attrEmail)?.trim().toLowerCase() ?? null;
  const verified = authUser.claims?.email_verified === true;
  return { email: rawEmail && rawEmail.length > 0 ? rawEmail : null, verified };
}

async function syncUserRecord(authUser: AuthenticatedUser): Promise<UserProfile> {
  const existing = await kysely
    .selectFrom("users")
    .select(["id", "username", "display_name", "bio", "created_at"])
    .where("oidc_user_id", "=", authUser.userSub)
    .executeTakeFirst();

  if (existing) {
    return {
      id: existing.id,
      username: existing.username,
      displayName: existing.display_name,
      bio: existing.bio,
      createdAt: toIsoString(existing.created_at) ?? new Date().toISOString(),
    };
  }

  const { email, verified } = extractVerifiedEmail(authUser);

  // 旧環境からの移行ユーザー自動紐付けは ID トークンの email_verified === true のみ許可する
  if (email && verified) {
    const legacy = await kysely
      .selectFrom("users")
      .select(["id", "oidc_user_id", "username", "display_name", "bio", "created_at"])
      .where("email", "=", email)
      .executeTakeFirst();

    if (legacy && legacy.oidc_user_id === null) {
      await kysely
        .updateTable("users")
        .set({
          oidc_user_id: authUser.userSub,
          updated_at: new Date(),
        })
        .where("id", "=", legacy.id)
        .execute();

      return {
        id: legacy.id,
        username: legacy.username,
        displayName: legacy.display_name,
        bio: legacy.bio,
        createdAt: toIsoString(legacy.created_at) ?? new Date().toISOString(),
      };
    }
  }

  const displayNameRaw =
    (typeof authUser.claims?.name === "string" && authUser.claims.name.trim()) ||
    (email ? email.split("@")[0] : "") ||
    "Composer";
  const displayName = displayNameRaw.slice(0, 60);
  const baseUsername = sanitizeUsername(email ? email.split("@")[0] : displayName);
  const id = generateId();
  const userEmail = email ?? `${id}@users.chiptu.be`;
  const now = new Date();

  for (let attempt = 0; attempt < 5; attempt++) {
    const candidateUsername =
      attempt === 0 ? baseUsername : `${baseUsername.slice(0, 23)}_${generateId(4).toLowerCase()}`;

    try {
      await kysely
        .insertInto("users")
        .values({
          id,
          oidc_user_id: authUser.userSub,
          email: userEmail,
          username: candidateUsername,
          display_name: displayName,
          bio: "",
          created_at: now,
          updated_at: now,
        })
        .execute();

      return {
        id,
        username: candidateUsername,
        displayName,
        bio: "",
        createdAt: now.toISOString(),
      };
    } catch (err: unknown) {
      if (!isBlocksError(err, DatabaseErrors.UniqueConstraintViolation)) {
        throw err;
      }
      // 同時ログインで既に作成されていた場合は既存レコードを返す
      const raced = await kysely
        .selectFrom("users")
        .select(["id", "username", "display_name", "bio", "created_at"])
        .where("oidc_user_id", "=", authUser.userSub)
        .executeTakeFirst();
      if (raced) {
        return {
          id: raced.id,
          username: raced.username,
          displayName: raced.display_name,
          bio: raced.bio,
          createdAt: toIsoString(raced.created_at) ?? now.toISOString(),
        };
      }
    }
  }

  throw new ApiError("Could not create user profile", 500);
}

async function getOptionalUser(context: BlocksContext): Promise<UserProfile | null> {
  const authUser = await auth.getCurrentUser(context);
  if (!authUser) return null;
  return syncUserRecord(authUser);
}

async function requireAppUser(context: BlocksContext): Promise<UserProfile> {
  const authUser = await auth.requireAuth(context);
  return syncUserRecord(authUser);
}

async function loadTagsByTuneIds(tuneIds: string[]): Promise<Map<string, TuneTagItem[]>> {
  const map = new Map<string, TuneTagItem[]>();
  if (tuneIds.length === 0) return map;

  const rows = await kysely
    .selectFrom("tune_tags")
    .innerJoin("tags", "tags.id", "tune_tags.tag_id")
    .select(["tune_tags.tune_id", "tags.slug", "tags.name"])
    .where("tune_tags.tune_id", "in", tuneIds)
    .execute();

  for (const row of rows) {
    const list = map.get(row.tune_id) ?? [];
    list.push({ slug: row.slug, name: row.name });
    map.set(row.tune_id, list);
  }
  return map;
}

async function syncTuneTags(tuneId: string, rawTags: string[]): Promise<void> {
  await kysely.deleteFrom("tune_tags").where("tune_id", "=", tuneId).execute();

  const deduped = new Map<string, string>();
  for (const raw of rawTags) {
    const slug = normalizeTagSlug(raw);
    if (slug && !deduped.has(slug)) {
      deduped.set(slug, raw.trim());
    }
  }

  for (const [slug, name] of deduped) {
    let tag = await kysely
      .selectFrom("tags")
      .select(["id"])
      .where("slug", "=", slug)
      .executeTakeFirst();

    if (!tag) {
      const tagId = generateId();
      try {
        await kysely.insertInto("tags").values({ id: tagId, slug, name }).execute();
        tag = { id: tagId };
      } catch (err: unknown) {
        if (!isBlocksError(err, DatabaseErrors.UniqueConstraintViolation)) throw err;
        tag = await kysely
          .selectFrom("tags")
          .select(["id"])
          .where("slug", "=", slug)
          .executeTakeFirst();
      }
    }

    if (tag) {
      await kysely.insertInto("tune_tags").values({ tune_id: tuneId, tag_id: tag.id }).execute();
    }
  }
}

async function hydrateTunes(
  rows: Array<{
    id: string;
    title: string;
    description: string;
    status: string;
    duration_ms: number;
    bpm: number;
    track_count: number;
    note_count: number;
    play_count: number;
    like_count: number;
    comment_count: number;
    thumbnail_json: string;
    published_at: Date | string | null;
    created_at: Date | string;
    author_id: string;
    author_username: string;
    author_display_name: string;
  }>,
): Promise<TuneListItem[]> {
  const tagMap = await loadTagsByTuneIds(rows.map((r) => r.id));

  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    description: row.description,
    status: (row.status === "draft" ? "draft" : "published") as TuneStatus,
    durationMs: Number(row.duration_ms),
    bpm: Number(row.bpm),
    trackCount: Number(row.track_count),
    noteCount: Number(row.note_count),
    playCount: Number(row.play_count),
    likeCount: Number(row.like_count),
    commentCount: Number(row.comment_count),
    thumbnail: safeParseThumbnail(row.thumbnail_json),
    tags: tagMap.get(row.id) ?? [],
    author: {
      id: row.author_id,
      username: row.author_username,
      displayName: row.author_display_name,
    },
    publishedAt: toIsoString(row.published_at),
    createdAt: toIsoString(row.created_at) ?? new Date().toISOString(),
  }));
}

export const users = new ApiNamespace(scope, "users", (context) => ({
  async me(): Promise<UserProfile | null> {
    return getOptionalUser(context);
  },

  async getByUsername(username: string): Promise<{
    profile: UserProfile;
    tunes: TuneListItem[];
  } | null> {
    const clean = username.trim().toLowerCase();
    if (!clean) return null;

    const user = await kysely
      .selectFrom("users")
      .select(["id", "username", "display_name", "bio", "created_at"])
      .where("username", "=", clean)
      .executeTakeFirst();

    if (!user) return null;

    const rows = await kysely
      .selectFrom("tunes")
      .innerJoin("users", "users.id", "tunes.user_id")
      .select([
        "tunes.id",
        "tunes.title",
        "tunes.description",
        "tunes.status",
        "tunes.duration_ms",
        "tunes.bpm",
        "tunes.track_count",
        "tunes.note_count",
        "tunes.play_count",
        "tunes.like_count",
        "tunes.comment_count",
        "tunes.thumbnail_json",
        "tunes.published_at",
        "tunes.created_at",
        "users.id as author_id",
        "users.username as author_username",
        "users.display_name as author_display_name",
      ])
      .where("tunes.user_id", "=", user.id)
      .where("tunes.status", "=", "published")
      .orderBy("tunes.published_at", "desc")
      .limit(MAX_PAGE_LIMIT)
      .execute();

    return {
      profile: {
        id: user.id,
        username: user.username,
        displayName: user.display_name,
        bio: user.bio,
        createdAt: toIsoString(user.created_at) ?? new Date().toISOString(),
      },
      tunes: await hydrateTunes(rows),
    };
  },

  async updateProfile(input: {
    username: string;
    displayName: string;
    bio: string;
  }): Promise<UserProfile> {
    const me = await requireAppUser(context);
    const parsed = parseOrThrow(updateProfileInputSchema, input);

    try {
      await kysely
        .updateTable("users")
        .set({
          username: parsed.username,
          display_name: parsed.displayName,
          bio: parsed.bio,
          updated_at: new Date(),
        })
        .where("id", "=", me.id)
        .execute();
    } catch (err: unknown) {
      if (isBlocksError(err, DatabaseErrors.UniqueConstraintViolation)) {
        throw new ApiError("Username is already taken", 409);
      }
      throw err;
    }

    return {
      ...me,
      username: parsed.username,
      displayName: parsed.displayName,
      bio: parsed.bio,
    };
  },

  async listMyTunes(): Promise<TuneListItem[]> {
    const me = await requireAppUser(context);
    const rows = await kysely
      .selectFrom("tunes")
      .innerJoin("users", "users.id", "tunes.user_id")
      .select([
        "tunes.id",
        "tunes.title",
        "tunes.description",
        "tunes.status",
        "tunes.duration_ms",
        "tunes.bpm",
        "tunes.track_count",
        "tunes.note_count",
        "tunes.play_count",
        "tunes.like_count",
        "tunes.comment_count",
        "tunes.thumbnail_json",
        "tunes.published_at",
        "tunes.created_at",
        "users.id as author_id",
        "users.username as author_username",
        "users.display_name as author_display_name",
      ])
      .where("tunes.user_id", "=", me.id)
      .orderBy("tunes.created_at", "desc")
      .limit(100)
      .execute();

    return hydrateTunes(rows);
  },

  async listMyLikes(): Promise<TuneListItem[]> {
    const me = await requireAppUser(context);
    const rows = await kysely
      .selectFrom("tune_likes")
      .innerJoin("tunes", "tunes.id", "tune_likes.tune_id")
      .innerJoin("users", "users.id", "tunes.user_id")
      .select([
        "tunes.id",
        "tunes.title",
        "tunes.description",
        "tunes.status",
        "tunes.duration_ms",
        "tunes.bpm",
        "tunes.track_count",
        "tunes.note_count",
        "tunes.play_count",
        "tunes.like_count",
        "tunes.comment_count",
        "tunes.thumbnail_json",
        "tunes.published_at",
        "tunes.created_at",
        "users.id as author_id",
        "users.username as author_username",
        "users.display_name as author_display_name",
      ])
      .where("tune_likes.user_id", "=", me.id)
      .where("tunes.status", "=", "published")
      .orderBy("tune_likes.created_at", "desc")
      .limit(MAX_PAGE_LIMIT)
      .execute();

    return hydrateTunes(rows);
  },

  async deleteAccount(): Promise<{ deletedTunes: number }> {
    const me = await requireAppUser(context);

    const ownedTunes = await kysely
      .selectFrom("tunes")
      .select(["id", "midi_file_key"])
      .where("user_id", "=", me.id)
      .execute();

    const tuneIds = ownedTunes.map((t) => t.id);
    const fileKeys = ownedTunes.map((t) => t.midi_file_key);

    if (tuneIds.length > 0) {
      await kysely.deleteFrom("tune_tags").where("tune_id", "in", tuneIds).execute();
      await kysely.deleteFrom("tune_likes").where("tune_id", "in", tuneIds).execute();
      await kysely.deleteFrom("tune_comments").where("tune_id", "in", tuneIds).execute();
      await kysely.deleteFrom("tunes").where("id", "in", tuneIds).execute();
    }

    await kysely.deleteFrom("tune_likes").where("user_id", "=", me.id).execute();
    await kysely.deleteFrom("tune_comments").where("user_id", "=", me.id).execute();
    await kysely.deleteFrom("users").where("id", "=", me.id).execute();

    if (fileKeys.length > 0) {
      await midiFiles.deleteBatch(fileKeys);
    }

    return { deletedTunes: tuneIds.length };
  },
}));

export const tunes = new ApiNamespace(scope, "tunes", (context) => ({
  async list(input?: {
    sort?: "latest" | "popular";
    query?: string;
    tag?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ items: TuneListItem[]; hasMore: boolean }> {
    const parsed = parseOrThrow(listTunesInputSchema, input ?? {});

    let tagTuneIds: string[] | null = null;
    if (parsed.tag) {
      const slug = normalizeTagSlug(parsed.tag);
      if (!slug) return { items: [], hasMore: false };
      const tagRow = await kysely
        .selectFrom("tags")
        .select(["id"])
        .where("slug", "=", slug)
        .executeTakeFirst();
      if (!tagRow) return { items: [], hasMore: false };

      const links = await kysely
        .selectFrom("tune_tags")
        .select(["tune_id"])
        .where("tag_id", "=", tagRow.id)
        .execute();
      tagTuneIds = links.map((l) => l.tune_id);
      if (tagTuneIds.length === 0) return { items: [], hasMore: false };
    }

    let query = kysely
      .selectFrom("tunes")
      .innerJoin("users", "users.id", "tunes.user_id")
      .select([
        "tunes.id",
        "tunes.title",
        "tunes.description",
        "tunes.status",
        "tunes.duration_ms",
        "tunes.bpm",
        "tunes.track_count",
        "tunes.note_count",
        "tunes.play_count",
        "tunes.like_count",
        "tunes.comment_count",
        "tunes.thumbnail_json",
        "tunes.published_at",
        "tunes.created_at",
        "users.id as author_id",
        "users.username as author_username",
        "users.display_name as author_display_name",
      ])
      .where("tunes.status", "=", "published");

    if (tagTuneIds) {
      query = query.where("tunes.id", "in", tagTuneIds);
    }

    if (parsed.query) {
      const pattern = `%${parsed.query}%`;
      query = query.where((eb) =>
        eb.or([eb("tunes.title", "ilike", pattern), eb("tunes.description", "ilike", pattern)]),
      );
    }

    query =
      parsed.sort === "popular"
        ? query.orderBy("tunes.like_count", "desc").orderBy("tunes.play_count", "desc")
        : query.orderBy("tunes.published_at", "desc").orderBy("tunes.created_at", "desc");

    const rows = await query
      .limit(parsed.limit + 1)
      .offset(parsed.offset)
      .execute();
    const hasMore = rows.length > parsed.limit;
    const sliced = hasMore ? rows.slice(0, parsed.limit) : rows;

    return {
      items: await hydrateTunes(sliced),
      hasMore,
    };
  },

  async get(id: string) {
    const cleanId = id.trim();
    if (!cleanId) return null;

    const row = await kysely
      .selectFrom("tunes")
      .innerJoin("users", "users.id", "tunes.user_id")
      .select([
        "tunes.id",
        "tunes.user_id",
        "tunes.title",
        "tunes.description",
        "tunes.midi_file_key",
        "tunes.status",
        "tunes.duration_ms",
        "tunes.bpm",
        "tunes.track_count",
        "tunes.note_count",
        "tunes.play_count",
        "tunes.like_count",
        "tunes.comment_count",
        "tunes.thumbnail_json",
        "tunes.published_at",
        "tunes.created_at",
        "users.id as author_id",
        "users.username as author_username",
        "users.display_name as author_display_name",
      ])
      .where("tunes.id", "=", cleanId)
      .executeTakeFirst();

    if (!row) return null;

    const viewer = await getOptionalUser(context);
    if (row.status !== "published" && viewer?.id !== row.user_id) {
      return null;
    }

    const [hydrated] = await hydrateTunes([row]);
    const likedRow = viewer
      ? await kysely
          .selectFrom("tune_likes")
          .select(["tune_id"])
          .where("tune_id", "=", row.id)
          .where("user_id", "=", viewer.id)
          .executeTakeFirst()
      : undefined;

    const midiFileHandle = await midiFiles.getFileHandle(row.midi_file_key, {
      expiresIn: 3600,
    });

    return {
      tune: hydrated,
      likedByMe: Boolean(likedRow),
      isOwner: viewer?.id === row.user_id,
      midiFileHandle,
    };
  },

  async listRelated(id: string, limit = 6): Promise<TuneListItem[]> {
    const cleanId = id.trim();
    const cappedLimit = Math.max(1, Math.min(20, Math.floor(limit)));

    const current = await kysely
      .selectFrom("tunes")
      .select(["id", "user_id"])
      .where("id", "=", cleanId)
      .where("status", "=", "published")
      .executeTakeFirst();

    if (!current) return [];

    const currentTags = await kysely
      .selectFrom("tune_tags")
      .select(["tag_id"])
      .where("tune_id", "=", cleanId)
      .execute();

    let candidateIds: string[] = [];
    if (currentTags.length > 0) {
      const siblingLinks = await kysely
        .selectFrom("tune_tags")
        .select(["tune_id"])
        .where(
          "tag_id",
          "in",
          currentTags.map((t) => t.tag_id),
        )
        .where("tune_id", "!=", cleanId)
        .execute();
      candidateIds = [...new Set(siblingLinks.map((l) => l.tune_id))];
    }

    let rows =
      candidateIds.length > 0
        ? await kysely
            .selectFrom("tunes")
            .innerJoin("users", "users.id", "tunes.user_id")
            .select([
              "tunes.id",
              "tunes.title",
              "tunes.description",
              "tunes.status",
              "tunes.duration_ms",
              "tunes.bpm",
              "tunes.track_count",
              "tunes.note_count",
              "tunes.play_count",
              "tunes.like_count",
              "tunes.comment_count",
              "tunes.thumbnail_json",
              "tunes.published_at",
              "tunes.created_at",
              "users.id as author_id",
              "users.username as author_username",
              "users.display_name as author_display_name",
            ])
            .where("tunes.id", "in", candidateIds)
            .where("tunes.status", "=", "published")
            .orderBy("tunes.like_count", "desc")
            .limit(cappedLimit)
            .execute()
        : [];

    if (rows.length < cappedLimit) {
      const excludeIds = [cleanId, ...rows.map((r) => r.id)];
      const fallback = await kysely
        .selectFrom("tunes")
        .innerJoin("users", "users.id", "tunes.user_id")
        .select([
          "tunes.id",
          "tunes.title",
          "tunes.description",
          "tunes.status",
          "tunes.duration_ms",
          "tunes.bpm",
          "tunes.track_count",
          "tunes.note_count",
          "tunes.play_count",
          "tunes.like_count",
          "tunes.comment_count",
          "tunes.thumbnail_json",
          "tunes.published_at",
          "tunes.created_at",
          "users.id as author_id",
          "users.username as author_username",
          "users.display_name as author_display_name",
        ])
        .where("tunes.status", "=", "published")
        .where("tunes.id", "not in", excludeIds)
        .orderBy("tunes.published_at", "desc")
        .limit(cappedLimit - rows.length)
        .execute();
      rows = [...rows, ...fallback];
    }

    return hydrateTunes(rows);
  },

  async recordPlay(id: string): Promise<void> {
    const cleanId = id.trim();
    if (!cleanId) return;
    await db.execute(
      sql`UPDATE tunes SET play_count = play_count + 1 WHERE id = ${cleanId} AND status = 'published'`,
    );
  },

  async requestUpload(input: {
    fileSize: number;
    contentType?: "audio/midi" | "audio/x-midi" | "application/octet-stream";
  }) {
    const me = await requireAppUser(context);
    const parsed = parseOrThrow(requestUploadInputSchema, input);
    const uploadId = generateId(12);
    const tempKey = `uploads/${me.id}/${uploadId}.mid`;

    const uploadHandle = await midiFiles.createUploadHandle(tempKey, {
      contentType: parsed.contentType,
      contentLength: parsed.fileSize,
      expiresIn: 600,
    });

    return { uploadId, uploadHandle };
  },

  async create(input: {
    uploadId: string;
    title: string;
    description?: string;
    tags?: string[];
    status?: TuneStatus;
  }): Promise<TuneListItem> {
    const me = await requireAppUser(context);
    const parsed = parseOrThrow(createTuneInputSchema, input);
    const tempKey = `uploads/${me.id}/${parsed.uploadId}.mid`;

    const uploaded = await midiFiles.get(tempKey);
    if (!uploaded) {
      throw new ApiError("Uploaded MIDI file not found or expired", 404);
    }

    let summary;
    let thumbnail: PianoRollNotePreview[];
    try {
      const song = parseSmf(uploaded.body);
      summary = summarizeMidiUpload(song);
      thumbnail = extractPianoRollThumbnail(song);
    } catch (err: unknown) {
      await midiFiles.delete(tempKey);
      if (err instanceof SmfParseError) {
        throw new ApiError(`Invalid MIDI file: ${err.message}`, 400);
      }
      throw new ApiError("Failed to parse MIDI file", 400);
    }

    const tuneId = generateId();
    const finalKey = `tunes/${tuneId}.mid`;
    const now = new Date();
    const publishedAt = parsed.status === "published" ? now : null;

    await midiFiles.put(finalKey, uploaded.body, {
      contentType: "audio/midi",
      cacheControl: "public, max-age=31536000, immutable",
    });

    try {
      await kysely
        .insertInto("tunes")
        .values({
          id: tuneId,
          user_id: me.id,
          title: parsed.title,
          description: parsed.description,
          midi_file_key: finalKey,
          status: parsed.status,
          duration_ms: summary.durationMs,
          bpm: Math.round(summary.initialBpm),
          track_count: summary.trackCount,
          note_count: summary.noteCount,
          play_count: 0,
          like_count: 0,
          comment_count: 0,
          thumbnail_json: JSON.stringify(thumbnail),
          published_at: publishedAt,
          created_at: now,
          updated_at: now,
        })
        .execute();

      await syncTuneTags(tuneId, parsed.tags);
    } catch (err: unknown) {
      await midiFiles.delete(finalKey);
      throw err;
    }

    await midiFiles.delete(tempKey);

    const tagMap = await loadTagsByTuneIds([tuneId]);
    return {
      id: tuneId,
      title: parsed.title,
      description: parsed.description,
      status: parsed.status,
      durationMs: summary.durationMs,
      bpm: Math.round(summary.initialBpm),
      trackCount: summary.trackCount,
      noteCount: summary.noteCount,
      playCount: 0,
      likeCount: 0,
      commentCount: 0,
      thumbnail,
      tags: tagMap.get(tuneId) ?? [],
      author: {
        id: me.id,
        username: me.username,
        displayName: me.displayName,
      },
      publishedAt: publishedAt ? publishedAt.toISOString() : null,
      createdAt: now.toISOString(),
    };
  },

  async update(input: {
    id: string;
    title: string;
    description: string;
    tags: string[];
    status: TuneStatus;
  }): Promise<{ ok: true }> {
    const me = await requireAppUser(context);
    const parsed = parseOrThrow(updateTuneInputSchema, input);

    const existing = await kysely
      .selectFrom("tunes")
      .select(["id", "user_id", "published_at"])
      .where("id", "=", parsed.id)
      .executeTakeFirst();

    if (!existing) throw new ApiError("Tune not found", 404);
    if (existing.user_id !== me.id) throw new ApiError("Forbidden", 403);

    const now = new Date();
    const publishedAt =
      parsed.status === "published" ? (existing.published_at ?? now) : existing.published_at;

    await kysely
      .updateTable("tunes")
      .set({
        title: parsed.title,
        description: parsed.description,
        status: parsed.status,
        published_at: publishedAt,
        updated_at: now,
      })
      .where("id", "=", parsed.id)
      .execute();

    await syncTuneTags(parsed.id, parsed.tags);
    return { ok: true };
  },

  async remove(id: string): Promise<{ ok: true }> {
    const me = await requireAppUser(context);
    const cleanId = id.trim();

    const existing = await kysely
      .selectFrom("tunes")
      .select(["id", "user_id", "midi_file_key"])
      .where("id", "=", cleanId)
      .executeTakeFirst();

    if (!existing) throw new ApiError("Tune not found", 404);
    if (existing.user_id !== me.id) throw new ApiError("Forbidden", 403);

    await kysely.deleteFrom("tune_tags").where("tune_id", "=", cleanId).execute();
    await kysely.deleteFrom("tune_likes").where("tune_id", "=", cleanId).execute();
    await kysely.deleteFrom("tune_comments").where("tune_id", "=", cleanId).execute();
    await kysely.deleteFrom("tunes").where("id", "=", cleanId).execute();
    await midiFiles.delete(existing.midi_file_key);

    return { ok: true };
  },

  async toggleLike(id: string): Promise<{ liked: boolean; likeCount: number }> {
    const me = await requireAppUser(context);
    const cleanId = id.trim();

    return db.transaction(
      async (tx) => {
        const tune = await tx.queryOne<{ id: string; like_count: number; status: string }>(
          sql`SELECT id, like_count, status FROM tunes WHERE id = ${cleanId} FOR UPDATE`,
        );
        if (!tune || tune.status !== "published") {
          throw new ApiError("Tune not found", 404);
        }

        const existing = await tx.queryOne<{ tune_id: string }>(
          sql`SELECT tune_id FROM tune_likes WHERE tune_id = ${cleanId} AND user_id = ${me.id}`,
        );

        if (existing) {
          await tx.execute(
            sql`DELETE FROM tune_likes WHERE tune_id = ${cleanId} AND user_id = ${me.id}`,
          );
          const nextCount = Math.max(0, Number(tune.like_count) - 1);
          await tx.execute(sql`UPDATE tunes SET like_count = ${nextCount} WHERE id = ${cleanId}`);
          return { liked: false, likeCount: nextCount };
        }

        await tx.execute(
          sql`INSERT INTO tune_likes (tune_id, user_id) VALUES (${cleanId}, ${me.id})`,
        );
        const nextCount = Number(tune.like_count) + 1;
        await tx.execute(sql`UPDATE tunes SET like_count = ${nextCount} WHERE id = ${cleanId}`);
        return { liked: true, likeCount: nextCount };
      },
      { retryOnConflict: true },
    );
  },

  async listComments(tuneId: string, limit = 50): Promise<TuneCommentItem[]> {
    const cleanId = tuneId.trim();
    const capped = Math.max(1, Math.min(100, Math.floor(limit)));

    const tune = await kysely
      .selectFrom("tunes")
      .select(["id", "user_id", "status"])
      .where("id", "=", cleanId)
      .executeTakeFirst();

    if (!tune) return [];
    if (tune.status !== "published") {
      const viewer = await getOptionalUser(context);
      if (viewer?.id !== tune.user_id) return [];
    }

    const rows = await kysely
      .selectFrom("tune_comments")
      .innerJoin("users", "users.id", "tune_comments.user_id")
      .select([
        "tune_comments.id",
        "tune_comments.tune_id",
        "tune_comments.body",
        "tune_comments.created_at",
        "users.id as author_id",
        "users.username as author_username",
        "users.display_name as author_display_name",
      ])
      .where("tune_comments.tune_id", "=", cleanId)
      .orderBy("tune_comments.created_at", "asc")
      .limit(capped)
      .execute();

    return rows.map((row) => ({
      id: row.id,
      tuneId: row.tune_id,
      body: row.body,
      author: {
        id: row.author_id,
        username: row.author_username,
        displayName: row.author_display_name,
      },
      createdAt: toIsoString(row.created_at) ?? new Date().toISOString(),
    }));
  },

  async addComment(input: { tuneId: string; body: string }): Promise<TuneCommentItem> {
    const me = await requireAppUser(context);
    const parsed = parseOrThrow(addCommentInputSchema, input);
    const commentId = generateId();
    const now = new Date();

    await db.transaction(
      async (tx) => {
        const tune = await tx.queryOne<{ id: string; comment_count: number; status: string }>(
          sql`SELECT id, comment_count, status FROM tunes WHERE id = ${parsed.tuneId} FOR UPDATE`,
        );
        if (!tune || tune.status !== "published") {
          throw new ApiError("Tune not found", 404);
        }

        await tx.execute(
          sql`INSERT INTO tune_comments (id, tune_id, user_id, body, created_at, updated_at) VALUES (${commentId}, ${parsed.tuneId}, ${me.id}, ${parsed.body}, ${now}, ${now})`,
        );
        const nextCount = Number(tune.comment_count) + 1;
        await tx.execute(
          sql`UPDATE tunes SET comment_count = ${nextCount} WHERE id = ${parsed.tuneId}`,
        );
      },
      { retryOnConflict: true },
    );

    return {
      id: commentId,
      tuneId: parsed.tuneId,
      body: parsed.body,
      author: {
        id: me.id,
        username: me.username,
        displayName: me.displayName,
      },
      createdAt: now.toISOString(),
    };
  },

  async deleteComment(commentId: string): Promise<{ ok: true }> {
    const me = await requireAppUser(context);
    const cleanId = commentId.trim();

    await db.transaction(
      async (tx) => {
        const comment = await tx.queryOne<{ id: string; tune_id: string; user_id: string }>(
          sql`SELECT id, tune_id, user_id FROM tune_comments WHERE id = ${cleanId}`,
        );
        if (!comment) throw new ApiError("Comment not found", 404);

        const tune = await tx.queryOne<{ id: string; user_id: string; comment_count: number }>(
          sql`SELECT id, user_id, comment_count FROM tunes WHERE id = ${comment.tune_id} FOR UPDATE`,
        );
        if (!tune) throw new ApiError("Tune not found", 404);
        if (comment.user_id !== me.id && tune.user_id !== me.id) {
          throw new ApiError("Forbidden", 403);
        }

        await tx.execute(sql`DELETE FROM tune_comments WHERE id = ${cleanId}`);
        const nextCount = Math.max(0, Number(tune.comment_count) - 1);
        await tx.execute(
          sql`UPDATE tunes SET comment_count = ${nextCount} WHERE id = ${comment.tune_id}`,
        );
      },
      { retryOnConflict: true },
    );

    return { ok: true };
  },

  async listPopularTags(limit = 12): Promise<PopularTagItem[]> {
    const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 24);
    const rows = await db.query<{ slug: string; name: string; tune_count: number | string }>(
      sql`SELECT tags.slug, tags.name, COUNT(tune_tags.tune_id) AS tune_count
          FROM tune_tags
          INNER JOIN tags ON tags.id = tune_tags.tag_id
          INNER JOIN tunes ON tunes.id = tune_tags.tune_id
          WHERE tunes.status = 'published'
          GROUP BY tags.id, tags.slug, tags.name
          ORDER BY tune_count DESC, tags.name ASC
          LIMIT ${safeLimit}`,
    );
    return rows.map((row) => ({
      slug: row.slug,
      name: row.name,
      count: Number(row.tune_count),
    }));
  },
}));
