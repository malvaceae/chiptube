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
  pageSchema,
  commentPageSchema,
  type PageRequest,
  type TuneSort,
  idSchema,
  profileLookupSchema,
  relatedLimitSchema,
  popularLimitSchema,
  addCommentInputSchema,
  likeInputSchema,
  createTuneInputSchema,
  listTunesInputSchema,
  requestUploadInputSchema,
  profileChangesSchema,
  type ProfileChanges,
  updateTuneInputSchema,
  type TuneStatus,
} from "../lib/validation/schemas";
import {
  parseOrThrow,
  type UserProfile,
  type TuneListItem,
  type TuneCommentItem,
  type PopularTagItem,
} from "./api";
import { listTunes, relatedTunes, listComments } from "./lists";
export type { Page } from "./lists";
import { describeTune, openTune, downloadTune, readableTune } from "./catalog";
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
import { removeAccount, removeTune, resumeRemoval } from "./removal";
import { createKysely } from "./db";
import { recordPlay, setLike, addComment, deleteComment } from "./social";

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

async function getSession(context: BlocksContext) {
  const identity = await auth.getCurrentUser(context);
  if (!identity) return null;
  const user = await lookupAccount(kysely, identity.userSub, accountKey(context, deployment), true);
  if (!user) throw new ApiError("Sign in again", 401);
  return user;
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

async function requireAccount(context: BlocksContext, accountId: string, includeDeleting = false) {
  const me = await requireAppUser(context, includeDeleting);
  if (me.id !== parseOrThrow(idSchema, accountId)) throw new ApiError("Account changed", 409);
  return me;
}

export const users = new ApiNamespace(scope, "users", (context) => ({
  async me(): Promise<UserProfile | null> {
    return getSession(context);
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
  async list(input?: PageRequest & { sort?: TuneSort; query?: string; tag?: string }) {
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

  async open(id: string, accountId: string | null) {
    const viewer = accountId === null ? null : await requireAccount(context, accountId);
    return openTune(kysely, midiFiles, parseOrThrow(idSchema, id), viewer?.id);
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

  async listRelated(id: string, limit = 6): Promise<TuneListItem[]> {
    const cleanId = parseOrThrow(idSchema, id);
    const cappedLimit = parseOrThrow(relatedLimitSchema, limit);

    return relatedTunes(kysely, cleanId, cappedLimit);
  },

  async recordPlay(id: string) {
    return recordPlay(kysely, parseOrThrow(idSchema, id));
  },

  async requestUpload(input: {
    accountId: string;
    fileSize: number;
    contentType?: "audio/midi" | "audio/x-midi" | "application/octet-stream";
  }) {
    const me = await requireAppUser(context);
    const parsed = parseOrThrow(requestUploadInputSchema.extend({ accountId: idSchema }), input);
    if (parsed.accountId !== me.id) throw new ApiError("Account changed", 409);
    return startUpload(kysely, midiFiles, me.id, parsed);
  },

  async cancelUpload(accountId: string, uploadId: string) {
    const me = await requireAccount(context, accountId);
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
  }): Promise<TuneListItem> {
    const me = await requireAppUser(context);
    return updateTune(kysely, me.id, parseOrThrow(updateTuneInputSchema, input));
  },

  async remove(id: string) {
    const me = await requireAppUser(context);
    const tuneId = parseOrThrow(idSchema, id);
    return resumeRemoval(() => removeTune(kysely, midiFiles, me.id, tuneId));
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
