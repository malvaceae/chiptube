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
import { generateId, toIsoString, type UserProfile } from "./api";
import { write, type AppDatabase, type DatabaseTables } from "./db";

type Identity = Pick<AuthenticatedUser, "userSub" | "claims">;
const profileColumns = ["id", "username", "display_name", "bio", "created_at"] as const;

function profile(
  row: Pick<Selectable<DatabaseTables["users"]>, (typeof profileColumns)[number]>,
): UserProfile {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    bio: row.bio,
    createdAt: toIsoString(row.created_at)!,
  };
}

export function publicProfile(db: AppDatabase, username: string) {
  return db
    .selectFrom("users")
    .select(profileColumns)
    .where("deleting_at", "is", null)
    .where((eb) =>
      eb.or([
        eb("username", "=", username),
        eb(
          "id",
          "in",
          eb.selectFrom("user_handles").select("user_id").where("username", "=", username),
        ),
      ]),
    )
    .executeTakeFirst()
    .then((row) => (row ? profile(row) : null));
}

function verifiedAddress(claims: Identity["claims"]) {
  if (claims?.email_verified !== true || typeof claims.email !== "string") return null;
  const value = claims.email.trim().toLowerCase();
  return value.length <= 320 && /^[^\s@\0]+@[^\s@\0]+$/u.test(value) ? value : null;
}

function mayLink(claims: Identity["claims"], email: string, legacySub: string | null) {
  if (claims?.iss !== "https://accounts.google.com") return false;
  if (legacySub !== null) return claims.sub === legacySub;
  return (
    email.endsWith("@gmail.com") ||
    (typeof claims.hd === "string" && claims.hd.toLowerCase() === email.split("@")[1])
  );
}

async function reserveHandle(tx: AppDatabase, id: string, username: string) {
  const existing = await tx
    .selectFrom("user_handles")
    .select("user_id")
    .where("username", "=", username)
    .executeTakeFirst();
  if (!existing) await tx.insertInto("user_handles").values({ user_id: id, username }).execute();
  else if (existing.user_id !== id) throw new ApiError("Username is already taken", 409);
}

export async function signInAccount(db: AppDatabase, identity: Identity) {
  const { userSub, claims } = identity;
  return write(
    db,
    async (tx) => {
      const current = await tx
        .selectFrom("users")
        .select(["id", "account_key", "deleting_at"])
        .where("oidc_user_id", "=", userSub)
        .forUpdate()
        .executeTakeFirst();
      if (current?.account_key) return current.account_key;
      const key = generateId(32);
      if (current) {
        await tx
          .updateTable("users")
          .set({ account_key: key })
          .where("id", "=", current.id)
          .execute();
        return key;
      }
      const email = verifiedAddress(claims);
      if (!email) throw new ApiError("A verified email address is required", 403);
      const subject =
        claims?.iss === "https://accounts.google.com" && typeof claims.sub === "string"
          ? claims.sub
          : null;
      const matches = await tx
        .selectFrom("users")
        .select([
          "id",
          "oidc_user_id",
          "email",
          "legacy_email_verified",
          "legacy_google_sub",
          "deleting_at",
        ])
        .where((eb) =>
          subject
            ? eb.or([eb("email", "=", email), eb("legacy_google_sub", "=", subject)])
            : eb("email", "=", email),
        )
        .limit(2)
        .forUpdate()
        .execute();
      const [existing] = matches;
      if (existing) {
        if (
          matches.length !== 1 ||
          existing.email !== email ||
          existing.deleting_at ||
          existing.oidc_user_id !== null ||
          existing.legacy_email_verified !== true ||
          !mayLink(claims, email, existing.legacy_google_sub)
        ) {
          throw new ApiError("Account verification required", 409);
        }
        const result = await tx
          .updateTable("users")
          .set({
            oidc_user_id: userSub,
            account_key: key,
            legacy_email_verified: null,
            legacy_google_sub: null,
            updated_at: new Date(),
          })
          .where("id", "=", existing.id)
          .where("oidc_user_id", "is", null)
          .where("email", "=", email)
          .where("legacy_email_verified", "=", true)
          .where("deleting_at", "is", null)
          .executeTakeFirst();
        if (result.numUpdatedRows !== 1n) throw new ApiError("Account verification required", 409);
        return key;
      }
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
          account_key: key,
        })
        .execute();
      await reserveHandle(tx, id, username);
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
  return row.deleting_at ? { ...profile(row), deleting: true } : profile(row);
}

export async function updateProfile(db: AppDatabase, id: string, input: ProfileChanges) {
  try {
    return await write(db, async (tx) => {
      const current = await tx
        .selectFrom("users")
        .select(["username"])
        .where("id", "=", id)
        .where("deleting_at", "is", null)
        .forUpdate()
        .executeTakeFirst();
      if (!current) throw new ApiError("Account unavailable", 403);
      if (input.username !== undefined && current.username !== input.username) {
        await reserveHandle(tx, id, current.username);
        await reserveHandle(tx, id, input.username);
      }
      const row = await tx
        .updateTable("users")
        .set({
          username: input.username,
          display_name: input.displayName,
          bio: input.bio,
          updated_at: new Date(),
        })
        .where("id", "=", id)
        .returning(profileColumns)
        .executeTakeFirstOrThrow();
      return profile(row);
    });
  } catch (error) {
    if (isBlocksError(error, DatabaseErrors.UniqueConstraintViolation))
      throw new ApiError("Username is already taken", 409);
    throw error;
  }
}
