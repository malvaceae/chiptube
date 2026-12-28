import {
  ApiError,
  ApiNamespace,
  Auth,
  Database,
  FileBucket,
  Scope,
  Secret,
  getDeploymentType,
  sql,
  stubIdp,
  type BlocksContext,
} from "aws-cdk-blocks";
import { DEFAULT_SMF_LIMITS } from "../lib/midi";
import {
  ALLOWED_MIDI_CONTENT_TYPES,
  MAX_PAGE_LIMIT,
  idSchema,
  profileLookupSchema,
  relatedLimitSchema,
  commentLimitSchema,
  popularLimitSchema,
  addCommentInputSchema,
  createTuneInputSchema,
  listTunesInputSchema,
  normalizeTagSlug,
  requestUploadInputSchema,
  updateProfileInputSchema,
  updateTuneInputSchema,
  type TuneStatus,
} from "../lib/validation/schemas";
import {
  generateId,
  parseOrThrow,
  toIsoString,
  type UserProfile,
  type TuneListItem,
  type TuneCommentItem,
  type PopularTagItem,
} from "./api";
import { hydrateTunes, tuneQuery } from "./catalog";
export type {
  UserProfile,
  TuneAuthor,
  TuneTagItem,
  PopularTagItem,
  TuneListItem,
  TuneCommentItem,
} from "./api";
import { cancelUpload, finishUpload, startUpload } from "./uploads";
import { updateTune } from "./tune-write";
import {
  accountKey,
  lookupAccount,
  signInAccount,
  setAccountCookie,
  publicProfile,
  updateProfile,
} from "./accounts";
import { createKysely } from "./db";

const scope = new Scope("chiptube");

const deployment = getDeploymentType();
const isProduction = deployment === "production";
const db = new Database(scope, "db");
const kysely = createKysely(db);
const googleClientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
if (isProduction && !googleClientId)
  throw new Error("GOOGLE_OAUTH_CLIENT_ID is required in production");
const googleClientSecret = new Secret(scope, "google-oauth-client-secret");

const auth = new Auth(scope, "auth", {
  store: "builtin",
  async onSignIn(user, context) {
    const key = await signInAccount(kysely, user);
    setAccountCookie(context.response.headers, deployment, key);
  },
  async onSignOut(_user, context) {
    setAccountCookie(context.response.headers, deployment, null);
  },
  providers: {
    google: isProduction
      ? {
          type: "oidc",
          issuer: "https://accounts.google.com",
          clientId: googleClientId!,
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

const uploadOrigins = isProduction
  ? ["https://chiptu.be"]
  : [
      "http://localhost:3000",
      "http://127.0.0.1:3000",
      "https://*.execute-api.ap-northeast-1.amazonaws.com",
      ...(process.env.ALLOWED_UPLOAD_ORIGIN ? [process.env.ALLOWED_UPLOAD_ORIGIN] : []),
    ];

const midiFiles = new FileBucket(scope, "midi-files", {
  lifecycleRules: [{ prefix: "uploads/", expirationDays: 1 }],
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

async function getOptionalUser(context: BlocksContext) {
  const identity = await auth.getCurrentUser(context);
  return identity ? lookupAccount(kysely, identity.userSub, accountKey(context, deployment)) : null;
}

async function requireAppUser(context: BlocksContext, includeDeleting = false) {
  const identity = await auth.requireAuth(context);
  const user = await lookupAccount(
    kysely,
    identity.userSub,
    accountKey(context, deployment),
    includeDeleting,
  );
  if (!user) throw new ApiError("Sign in again", 401);
  return user;
}

export const users = new ApiNamespace(scope, "users", (context) => ({
  async me(): Promise<UserProfile | null> {
    return getOptionalUser(context);
  },

  async getByUsername(username: string): Promise<{
    profile: UserProfile;
    tunes: TuneListItem[];
  } | null> {
    const clean = parseOrThrow(profileLookupSchema, username);

    const user = await publicProfile(kysely, clean);

    if (!user) return null;

    const rows = await tuneQuery(kysely)
      .where("tunes.user_id", "=", user.id)
      .where("tunes.status", "=", "published")
      .orderBy("tunes.published_at", "desc")
      .limit(MAX_PAGE_LIMIT)
      .execute();

    return {
      profile: user,
      tunes: await hydrateTunes(kysely, rows),
    };
  },

  async updateProfile(input: {
    username: string;
    displayName: string;
    bio: string;
  }): Promise<UserProfile> {
    const me = await requireAppUser(context);
    return updateProfile(kysely, me.id, parseOrThrow(updateProfileInputSchema, input));
  },

  async listMyTunes(): Promise<TuneListItem[]> {
    const me = await requireAppUser(context);
    const rows = await tuneQuery(kysely)
      .where("tunes.user_id", "=", me.id)
      .orderBy("tunes.created_at", "desc")
      .limit(100)
      .execute();

    return hydrateTunes(kysely, rows);
  },

  async listMyLikes(): Promise<TuneListItem[]> {
    const me = await requireAppUser(context);
    const rows = await tuneQuery(kysely)
      .innerJoin("tune_likes", "tunes.id", "tune_likes.tune_id")
      .where("tune_likes.user_id", "=", me.id)
      .where("tunes.status", "=", "published")
      .orderBy("tune_likes.created_at", "desc")
      .limit(MAX_PAGE_LIMIT)
      .execute();

    return hydrateTunes(kysely, rows);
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
    const parsed = parseOrThrow(listTunesInputSchema, input === undefined ? {} : input);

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

    let query = tuneQuery(kysely).where("tunes.status", "=", "published");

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
      items: await hydrateTunes(kysely, sliced),
      hasMore,
    };
  },

  async get(id: string) {
    const cleanId = parseOrThrow(idSchema, id);

    const row = await tuneQuery(kysely)
      .select(["tunes.user_id", "tunes.midi_file_key"])
      .where("tunes.id", "=", cleanId)
      .executeTakeFirst();

    if (!row) return null;

    const viewer = await getOptionalUser(context);
    if (row.status !== "published" && viewer?.id !== row.user_id) {
      return null;
    }

    const [hydrated] = await hydrateTunes(kysely, [row]);
    const likedRow = viewer
      ? await kysely
          .selectFrom("tune_likes")
          .select(["tune_id"])
          .where("tune_id", "=", row.id)
          .where("user_id", "=", viewer.id)
          .executeTakeFirst()
      : undefined;

    const midiFileHandle = await midiFiles.getFileHandle(row.midi_file_key, {
      expiresIn: 60,
    });

    return {
      tune: hydrated,
      likedByMe: Boolean(likedRow),
      isOwner: viewer?.id === row.user_id,
      midiFileHandle,
    };
  },

  async listRelated(id: string, limit = 6): Promise<TuneListItem[]> {
    const cleanId = parseOrThrow(idSchema, id);
    const cappedLimit = parseOrThrow(relatedLimitSchema, limit);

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
        ? await tuneQuery(kysely)
            .where("tunes.id", "in", candidateIds)
            .where("tunes.status", "=", "published")
            .orderBy("tunes.like_count", "desc")
            .limit(cappedLimit)
            .execute()
        : [];

    if (rows.length < cappedLimit) {
      const excludeIds = [cleanId, ...rows.map((r) => r.id)];
      const fallback = await tuneQuery(kysely)
        .where("tunes.status", "=", "published")
        .where("tunes.id", "not in", excludeIds)
        .orderBy("tunes.published_at", "desc")
        .limit(cappedLimit - rows.length)
        .execute();
      rows = [...rows, ...fallback];
    }

    return hydrateTunes(kysely, rows);
  },

  async recordPlay(id: string): Promise<void> {
    const cleanId = parseOrThrow(idSchema, id);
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
    return startUpload(kysely, midiFiles, me.id, parsed);
  },

  async cancelUpload(uploadId: string) {
    const me = await requireAppUser(context);
    return cancelUpload(kysely, me.id, parseOrThrow(idSchema, uploadId));
  },

  async create(input: {
    uploadId: string;
    title: string;
    description?: string;
    tags?: string[];
    status?: TuneStatus;
  }) {
    const me = await requireAppUser(context);
    return finishUpload(kysely, midiFiles, me.id, parseOrThrow(createTuneInputSchema, input));
  },

  async update(input: {
    id: string;
    title: string;
    description: string;
    tags: string[];
    status: TuneStatus;
  }): Promise<{ ok: true }> {
    const me = await requireAppUser(context);
    return updateTune(kysely, me.id, parseOrThrow(updateTuneInputSchema, input));
  },

  async remove(id: string): Promise<{ ok: true }> {
    const me = await requireAppUser(context);
    const cleanId = parseOrThrow(idSchema, id);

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
    const cleanId = parseOrThrow(idSchema, id);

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
    const cleanId = parseOrThrow(idSchema, tuneId);
    const capped = parseOrThrow(commentLimitSchema, limit);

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
    const cleanId = parseOrThrow(idSchema, commentId);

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
    const safeLimit = parseOrThrow(popularLimitSchema, limit);
    const rows = await db.query<{ slug: string; name: string; tune_count: number | string }>(
      sql`SELECT tags.slug, tags.slug AS name, COUNT(tune_tags.tune_id) AS tune_count
          FROM tune_tags
          INNER JOIN tags ON tags.id = tune_tags.tag_id
          INNER JOIN tunes ON tunes.id = tune_tags.tune_id
          WHERE tunes.status = 'published'
          GROUP BY tags.id, tags.slug
          ORDER BY tune_count DESC, tags.slug ASC
          LIMIT ${safeLimit}`,
    );
    return rows.map((row) => ({
      slug: row.slug,
      name: row.name,
      count: Number(row.tune_count),
    }));
  },
}));
