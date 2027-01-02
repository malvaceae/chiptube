import { randomBytes } from "node:crypto";
import {
  ApiError,
  DatabaseErrors,
  isBlocksError,
  type AuthenticatedUser,
  type BlocksContext,
  type DeploymentType,
} from "aws-cdk-blocks";
import type { ProfileChanges } from "../lib/validation/schemas";
import type { Selectable } from "kysely";
import { avatarUrl, collectAvatars, prepareAvatar } from "./avatar";
import { checkAvatarKey, retainFile, type MediaFiles } from "./files";
import { generateId, toIsoString, type UserProfile } from "./api";
import { write, type AppDatabase, type DatabaseTables } from "./db";

export const googleIssuer = "https://accounts.google.com";

type Identity = Pick<AuthenticatedUser, "userSub" | "claims"> & {
  attributes?: { picture?: string };
};
const profileColumns = [
  "id",
  "username",
  "display_name",
  "bio",
  "avatar_key",
  "created_at",
] as const;

async function profile(
  files: MediaFiles | undefined,
  row: Pick<Selectable<DatabaseTables["users"]>, (typeof profileColumns)[number]>,
): Promise<UserProfile> {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    bio: row.bio,
    avatar: files ? await avatarUrl(files, row.avatar_key) : null,
    createdAt: toIsoString(row.created_at)!,
  };
}

export async function publicProfile(db: AppDatabase, files: MediaFiles, username: string) {
  const row = await db
    .selectFrom("users")
    .select(["id", "username", "display_name as displayName", "bio", "avatar_key"])
    .where("deleting_at", "is", null)
    .where("username", "=", username)
    .executeTakeFirst();
  if (!row) return null;
  const { avatar_key, ...user } = row;
  return { ...user, avatar: await avatarUrl(files, avatar_key) };
}

function verifiedAddress(claims: Identity["claims"]) {
  if (claims?.email_verified !== true || typeof claims.email !== "string") return null;
  const value = claims.email.trim().toLowerCase();
  return value.length <= 320 && /^[^\s@\0]+@[^\s@\0]+$/u.test(value) ? value : null;
}

function googlePicture(identity: Identity) {
  if (
    identity.claims?.iss !== googleIssuer ||
    typeof identity.claims.sub !== "string" ||
    identity.userSub !== googleIssuer + ":" + identity.claims.sub
  )
    return undefined;
  const raw = identity.attributes?.picture;
  if (typeof raw !== "string" || raw.length > 2048 || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
}

export async function signInAccount(db: AppDatabase, identity: Identity) {
  const { userSub, claims } = identity;
  const picture = googlePicture(identity);
  return write(
    db,
    async (tx) => {
      const current = await tx
        .selectFrom("users")
        .select("account_key")
        .where("oidc_user_id", "=", userSub)
        .forUpdate()
        .executeTakeFirst();
      if (current) {
        if (picture !== undefined)
          await tx
            .updateTable("users")
            .set({ google_picture_url: picture })
            .where("oidc_user_id", "=", userSub)
            .execute();
        return current.account_key;
      }
      const email = verifiedAddress(claims);
      if (!email) throw new ApiError("A verified email address is required", 403);
      const existing = await tx
        .selectFrom("users")
        .select("id")
        .where("email", "=", email)
        .executeTakeFirst();
      if (existing) throw new ApiError("Account verification required", 409);
      const key = generateId(32);
      const id = generateId();
      const username = "composer-" + randomBytes(6).toString("hex");
      await tx
        .insertInto("users")
        .values({
          id,
          username,
          email,
          display_name: "Composer",
          oidc_user_id: userSub,
          google_picture_url: picture ?? null,
          account_key: key,
        })
        .execute();
      return key;
    },
    true,
  );
}

// 直接OIDCでは別端末のセッションが残り得る。再登録後に旧セッションから新しいアカウントを開かせない。
export function setAccountCookie(headers: Headers, deployment: DeploymentType, key: string | null) {
  const attrs =
    deployment === "local"
      ? "SameSite=Lax"
      : deployment === "sandbox"
        ? "SameSite=None; Secure"
        : "SameSite=Lax; Secure";
  const name = deployment === "local" ? "ct_account" : "__Host-ct_account";
  headers.append(
    "Set-Cookie",
    `${name}=${key ?? ""}; Path=/; HttpOnly; ${attrs}; Max-Age=${key ? 2592000 : 0}`,
  );
}

export function accountKey(context: BlocksContext, deployment: DeploymentType) {
  const cookies = context.request.headers.get("cookie") ?? "";
  const name = deployment === "local" ? "ct_account" : "__Host-ct_account";
  return (
    cookies
      .split(";")
      .map((c) => c.trim())
      .find((c) => c.startsWith(name + "="))
      ?.slice(name.length + 1) ?? null
  );
}

export async function lookupAccount(
  db: AppDatabase,
  subject: string,
  key: string | null,
  includeDeleting = false,
  files?: MediaFiles,
) {
  if (!key) return null;
  let query = db
    .selectFrom("users")
    .select(profileColumns)
    .select("deleting_at")
    .where("oidc_user_id", "=", subject)
    .where("account_key", "=", key);
  if (!includeDeleting) query = query.where("deleting_at", "is", null);
  const row = await query.executeTakeFirst();
  if (!row) return null;
  return row.deleting_at
    ? { ...(await profile(undefined, row)), deleting: true }
    : profile(files, row);
}

export async function updateProfile(
  db: AppDatabase,
  files: MediaFiles,
  id: string,
  input: ProfileChanges,
) {
  const avatarKey = input.avatar ? await prepareAvatar(db, files, input.avatar) : input.avatar;
  try {
    const saved = await write(db, async (tx) => {
      if (avatarKey !== undefined) {
        const current = await tx
          .selectFrom("users")
          .select("avatar_key")
          .where("id", "=", id)
          .where("deleting_at", "is", null)
          .forUpdate()
          .executeTakeFirst();
        if (!current) throw new ApiError("Account unavailable", 403);
        if (avatarKey) await retainFile(tx, avatarKey);
        if (current.avatar_key)
          await tx
            .insertInto("file_cleanup")
            .values({ file_key: checkAvatarKey(current.avatar_key), due_at: new Date() })
            .execute();
      }
      const row = await tx
        .updateTable("users")
        .set({
          username: input.username,
          avatar_key: avatarKey,
          display_name: input.displayName,
          bio: input.bio,
          updated_at: new Date(),
        })
        .where("id", "=", id)
        .where("deleting_at", "is", null)
        .returning(profileColumns)
        .executeTakeFirst();
      if (!row) throw new ApiError("Account unavailable", 403);
      return profile(files, row);
    });
    await collectAvatars(db, files);
    return saved;
  } catch (error) {
    if (isBlocksError(error, DatabaseErrors.UniqueConstraintViolation))
      throw new ApiError("Username is already taken", 409);
    throw error;
  }
}
