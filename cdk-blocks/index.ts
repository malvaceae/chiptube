import {
  ApiError,
  ApiNamespace,
  Auth,
  type AuthOptions,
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
  MIDI_CONTENT_TYPE,
  pageSchema,
  commentPageSchema,
  type PageRequest,
  type PageCursor,
  type ListTunesRequest,
  idSchema,
  profileLookupSchema,
  relatedLimitSchema,
  relatedCursorSchema,
  popularLimitSchema,
  addCommentInputSchema,
  likeInputSchema,
  createTuneInputSchema,
  listTunesInputSchema,
  requestUploadInputSchema,
  profileChangesSchema,
  type ProfileChanges,
  updateTuneInputSchema,
  type UpdateTuneInput,
  type CreateTuneInput,
} from "../lib/validation/schemas";
import {
  parseOrThrow,
  type UserProfile,
  type TuneListItem,
  type TuneCommentItem,
  type PopularTagItem,
} from "./api";
import { listTunes, relatedTunes, listComments } from "./lists";
import type { Page } from "./lists";
export type { Page } from "./lists";
import { describeTune, likedByMe, openTune, downloadTune, readableTune } from "./catalog";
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
  googleIssuer,
  lookupAccount,
  signInAccount,
  setAccountCookie,
  publicProfile,
  updateProfile,
} from "./accounts";
import { removeAccount, removeTune, resumeRemoval } from "./removal";
import { createKysely } from "./db";
import { setLike, addComment, deleteComment } from "./social";
import { countView, ensureGuestCookie } from "./views";

const scope = new Scope("chiptube");

const deployment = getDeploymentType();
const isProduction = deployment === "production";
const db = new Database(scope, "db");
const kysely = createKysely(db);
const googleClientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
if (isProduction && !googleClientId)
  throw new Error("GOOGLE_OAUTH_CLIENT_ID is required in production");
const googleClientSecret = new Secret(scope, "google-oauth-client-secret");
const viewKey = new Secret(scope, "view-key", { generate: true });

// 集計の遅延でセッションや署名済みの詳細を返せなくしない。発行済みのSQLは取り消せない。
async function withViewKey<T>(
  context: BlocksContext,
  run: (key: string, timeout: Promise<never>) => T | Promise<T>,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("View timeout")), 1500);
    });
    const key = await Promise.race([viewKey.get(), timeout]);
    if (!key || key.length < 32) throw new Error("Missing view key");
    context.request.signal?.throwIfAborted();
    return await Promise.race([run(key, timeout), timeout]);
  } catch {
    console.warn("View tracking unavailable");
  } finally {
    clearTimeout(timer);
  }
}

// 標準の認証RPCと /auth/session は利用者の属性をブラウザーにも返す。
class AccountAuth<const O extends AuthOptions> extends Auth<O> {
  override async getCurrentUser(context: BlocksContext) {
    const user = await super.getCurrentUser(context);
    if (user) Reflect.deleteProperty(user.attributes, "picture");
    return user;
  }
}

const auth = new AccountAuth(scope, "auth", {
  store: "builtin",
  async onSignIn(user, context) {
    const key = await signInAccount(kysely, user);
    // /auth/exchange はこの利用者をそのまま返す。
    delete user.attributes.picture;
    setAccountCookie(context.response.headers, deployment, key);
  },
  async onSignOut(_user, context) {
    setAccountCookie(context.response.headers, deployment, null);
    await withViewKey(context, (key) => ensureGuestCookie(context, key));
  },
  providers: {
    google: isProduction
      ? {
          type: "oidc",
          issuer: googleIssuer,
          clientId: googleClientId!,
          clientSecret: googleClientSecret,
        }
      : stubIdp({
          users: [
            {
              sub: "demo-composer",
              email: "composer@example.com",
              name: "Demo Composer",
              extra: { email_verified: true, picture: "https://private.example.test/composer.png" },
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
    ];

const midiFiles = new FileBucket(scope, "midi-files", {
  lifecycleRules: [{ prefix: "uploads/", expirationDays: 1 }],
  maxUploadBytes: DEFAULT_SMF_LIMITS.maxBytes,
  allowedContentTypes: [MIDI_CONTENT_TYPE],
  corsRules: [
    {
      allowedOrigins: uploadOrigins,
      allowedMethods: ["GET", "PUT"],
      allowedHeaders: ["*"],
      maxAge: 3600,
    },
    {
      allowedOrigins: ["*"],
      allowedMethods: ["GET"],
      maxAge: 3600,
    },
  ],
});

async function getSession(context: BlocksContext) {
  const identity = await auth.getCurrentUser(context);
  if (!identity) return null;
  const user = await lookupAccount(kysely, identity.userSub, accountKey(context, deployment), true);
  if (!user) throw new ApiError("Sign in again", 401);
  return user;
}

async function requireAccount(context: BlocksContext, accountId: string, includeDeleting = false) {
  const identity = await auth.requireAuth(context);
  const user = await lookupAccount(
    kysely,
    identity.userSub,
    accountKey(context, deployment),
    includeDeleting,
  );
  if (!user) throw new ApiError("Sign in again", 401);
  if (user.id !== parseOrThrow(idSchema, accountId)) throw new ApiError("Account changed", 409);
  return user;
}

export const users = new ApiNamespace(scope, "users", (context) => ({
  async me(): Promise<UserProfile | null> {
    context.response.headers.set("Cache-Control", "private, no-store");
    const me = await getSession(context);
    if (!me) await withViewKey(context, (key) => ensureGuestCookie(context, key));
    return me;
  },

  async getByUsername(username: string, input?: PageRequest) {
    const clean = parseOrThrow(profileLookupSchema, username);
    const page = parseOrThrow(pageSchema, input === undefined ? {} : input);
    const user = await publicProfile(kysely, clean);
    if (!user) return null;
    return {
      profile: user,
      tunes: await listTunes(
        kysely,
        { ...page, sort: "latest" },
        { kind: "author", userId: user.id },
      ),
    };
  },

  async updateProfile(accountId: string, input: ProfileChanges): Promise<UserProfile> {
    const me = await requireAccount(context, accountId);
    return updateProfile(kysely, me.id, parseOrThrow(profileChangesSchema, input));
  },

  async listMyTunes(accountId: string, input?: PageRequest) {
    const me = await requireAccount(context, accountId);
    const page = parseOrThrow(pageSchema, input === undefined ? {} : input);
    return listTunes(kysely, { ...page, sort: "latest" }, { kind: "owned", userId: me.id });
  },

  async listMyLikes(accountId: string, input?: PageRequest) {
    const me = await requireAccount(context, accountId);
    const page = parseOrThrow(pageSchema, input === undefined ? {} : input);
    return listTunes(kysely, { ...page, sort: "latest" }, { kind: "liked", userId: me.id });
  },

  async pendingRemovals(accountId: string) {
    const me = await requireAccount(context, accountId);
    const rows = await kysely
      .selectFrom("tunes")
      .select("id")
      .where("user_id", "=", me.id)
      .where("status", "=", "deleting")
      .limit(10)
      .execute();
    return rows.map((row) => row.id);
  },

  async deleteAccount(accountId: string) {
    const me = await requireAccount(context, accountId, true);
    return resumeRemoval(() => removeAccount(kysely, midiFiles, me.id));
  },
}));

export const tunes = new ApiNamespace(scope, "tunes", (context) => ({
  async list(input?: ListTunesRequest) {
    return listTunes(kysely, parseOrThrow(listTunesInputSchema, input === undefined ? {} : input));
  },

  async get(id: string) {
    const cleanId = parseOrThrow(idSchema, id);
    const visible = await describeTune(kysely, cleanId);
    if (visible) return visible;
    const identity = await auth.getCurrentUser(context);
    if (!identity) return null;
    const me = await lookupAccount(kysely, identity.userSub, accountKey(context, deployment));
    return me ? describeTune(kysely, cleanId, me.id) : null;
  },

  async open(id: string, accountId: string | null, source?: "watch") {
    context.response.headers.set("Cache-Control", "private, no-store");
    if (source !== undefined && source !== "watch") throw new ApiError("Invalid source", 400);
    const viewer = accountId === null ? null : await requireAccount(context, accountId);
    const cleanId = parseOrThrow(idSchema, id);
    const detail = await openTune(kysely, midiFiles, cleanId, viewer?.id);
    if (source === "watch" && detail?.tune.status === "published" && !detail.isOwner) {
      const count = await withViewKey(context, async (key, timeout) => {
        if (viewer) return countView(kysely, cleanId, key, { accountId: viewer.id });
        // 公開情報を匿名で開く指定でも、認証済みの利用者をゲストにしない。
        if (await Promise.race([getSession(context), timeout])) return;
        context.request.signal?.throwIfAborted();
        return countView(kysely, cleanId, key, { headers: context.request.headers });
      });
      if (count !== undefined) detail.tune.playCount = count;
    }
    return detail;
  },

  async canPlay(id: string, accountId: string | null) {
    const viewer = accountId === null ? null : await requireAccount(context, accountId);
    const row = await readableTune(kysely, parseOrThrow(idSchema, id), viewer?.id)
      .clearSelect()
      .select("tunes.id")
      .executeTakeFirst();
    return Boolean(row);
  },

  async download(id: string, accountId: string | null) {
    const viewer = accountId === null ? null : await requireAccount(context, accountId);
    return downloadTune(kysely, midiFiles, parseOrThrow(idSchema, id), viewer?.id);
  },

  async listRelated(
    id: string,
    cursor?: PageCursor | null,
    limit = 6,
  ): Promise<Page<TuneListItem>> {
    const cleanId = parseOrThrow(idSchema, id);
    return relatedTunes(kysely, cleanId, {
      cursor: parseOrThrow(relatedCursorSchema.nullish(), cursor) ?? undefined,
      limit: parseOrThrow(relatedLimitSchema, limit),
    });
  },

  async requestUpload(accountId: string, input: { fileSize: number }) {
    const me = await requireAccount(context, accountId);
    return startUpload(kysely, midiFiles, me.id, parseOrThrow(requestUploadInputSchema, input));
  },

  async cancelUpload(accountId: string, uploadId: string) {
    const me = await requireAccount(context, accountId);
    return cancelUpload(kysely, me.id, parseOrThrow(idSchema, uploadId));
  },

  async create(accountId: string, input: CreateTuneInput) {
    const me = await requireAccount(context, accountId);
    return finishUpload(kysely, midiFiles, me.id, parseOrThrow(createTuneInputSchema, input));
  },

  async update(accountId: string, input: UpdateTuneInput): Promise<TuneListItem> {
    const me = await requireAccount(context, accountId);
    return updateTune(kysely, me.id, parseOrThrow(updateTuneInputSchema, input));
  },

  async remove(accountId: string, id: string) {
    const me = await requireAccount(context, accountId);
    const tuneId = parseOrThrow(idSchema, id);
    return resumeRemoval(() => removeTune(kysely, midiFiles, me.id, tuneId));
  },

  async isLiked(accountId: string, tuneId: string) {
    const me = await requireAccount(context, accountId);
    return likedByMe(kysely, parseOrThrow(idSchema, tuneId), me.id);
  },

  async setLike(accountId: string, input: { tuneId: string; liked: boolean }) {
    const me = await requireAccount(context, accountId);
    return setLike(kysely, me.id, parseOrThrow(likeInputSchema, input));
  },

  async listComments(tuneId: string, accountId: string | null, input?: PageRequest) {
    const cleanId = parseOrThrow(idSchema, tuneId);
    const page = parseOrThrow(commentPageSchema, input === undefined ? {} : input);
    const viewer = accountId === null ? null : await requireAccount(context, accountId);
    return listComments(kysely, cleanId, viewer?.id, page);
  },

  async addComment(
    accountId: string,
    input: {
      tuneId: string;
      body: string;
      requestId: string;
    },
  ): Promise<TuneCommentItem> {
    const me = await requireAccount(context, accountId);
    return addComment(kysely, me, parseOrThrow(addCommentInputSchema, input));
  },

  async deleteComment(accountId: string, commentId: string) {
    const me = await requireAccount(context, accountId);
    await deleteComment(kysely, me.id, parseOrThrow(idSchema, commentId));
    return { ok: true };
  },

  async listPopularTags(limit = 12): Promise<PopularTagItem[]> {
    const safeLimit = parseOrThrow(popularLimitSchema, limit);
    const rows = await db.query<{ slug: string; name: string; tune_count: number | string }>(
      sql`SELECT tags.slug, tags.slug AS name, COUNT(tune_tags.tune_id) AS tune_count
          FROM tune_tags
          INNER JOIN tags ON tags.id = tune_tags.tag_id
          INNER JOIN tunes ON tunes.id = tune_tags.tune_id
          INNER JOIN users ON users.id = tunes.user_id
          WHERE tunes.status = 'published' AND users.deleting_at IS NULL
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
