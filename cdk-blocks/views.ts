import { createHmac, timingSafeEqual } from "node:crypto";
import type { BlocksContext } from "aws-cdk-blocks";
import { generateId } from "./api";
import type { AppDatabase } from "./db";

const cookieName = "__Host-ct_viewer";
const lifetime = 30 * 24 * 60 * 60;

function sign(key: string, value: string) {
  return createHmac("sha256", key).update(value).digest("base64url");
}

function guestId(headers: Headers, key: string) {
  const cookies = (headers.get("cookie") ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(cookieName + "="));
  if (cookies.length !== 1) return null;
  const match = /^([\w-]{43})\.(\d{10})\.([\w-]{43})$/.exec(
    cookies[0].slice(cookieName.length + 1),
  );
  if (!match) return null;
  const [, id, expires, signature] = match;
  const expected = sign(key, `guest:${id}.${expires}`);
  return timingSafeEqual(Buffer.from(expected), Buffer.from(signature)) &&
    Number(expires) * 1000 > Date.now()
    ? id
    : null;
}

export function ensureGuestCookie(context: BlocksContext, key: string) {
  if (guestId(context.request.headers, key)) return;
  const value = `${generateId(32)}.${Math.floor(Date.now() / 1000) + lifetime}`;
  const signature = sign(key, "guest:" + value);
  context.response.headers.append(
    "Set-Cookie",
    `${cookieName}=${value}.${signature}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${lifetime}`,
  );
}

export async function countView(
  db: AppDatabase,
  id: string,
  key: string,
  viewer: { accountId: string } | { headers: Headers },
) {
  const account = "accountId" in viewer;
  const identity = account ? viewer.accountId : guestId(viewer.headers, key);
  if (!identity) return;
  const marker = sign(key, `view:${id}:${account ? "account" : "guest"}:${identity}`);
  let update = db
    .updateTable("tunes")
    .set((eb) => ({ play_count: eb("play_count", "+", 1), last_viewer: marker }))
    .where("id", "=", id)
    .where("status", "=", "published")
    .where("user_id", "in", db.selectFrom("users").select("id").where("deleting_at", "is", null))
    .where((eb) => eb.or([eb("last_viewer", "is", null), eb("last_viewer", "!=", marker)]));
  if (account)
    update = update
      .where("user_id", "!=", identity)
      .where((eb) =>
        eb.exists(
          db
            .selectFrom("users")
            .select("id")
            .where("id", "=", identity)
            .where("deleting_at", "is", null),
        ),
      );
  const row = await update.returning("play_count").executeTakeFirst();
  if (row) return Number(row.play_count);
}
