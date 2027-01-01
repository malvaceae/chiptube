import { createHash } from "node:crypto";
import { ApiError } from "aws-cdk-blocks";
import { toIsoString, type UserProfile } from "./api";
import { lockAccount, write, type AppDatabase } from "./db";

async function published(tx: AppDatabase, actor: string, tuneId: string) {
  await lockAccount(tx, actor);
  const tune = await tx
    .selectFrom("tunes")
    .innerJoin("users", "users.id", "tunes.user_id")
    .select(["tunes.id", "tunes.like_count"])
    .where("tunes.id", "=", tuneId)
    .where("tunes.status", "=", "published")
    .where("users.deleting_at", "is", null)
    .forUpdate()
    .executeTakeFirst();
  if (!tune) throw new ApiError("Tune not found", 404);
  return tune;
}

export async function recordPlay(db: AppDatabase, id: string, viewerId: string | undefined) {
  let update = db
    .updateTable("tunes")
    .set((eb) => ({ play_count: eb("play_count", "+", 1) }))
    .where("id", "=", id)
    .where("status", "=", "published")
    .where("user_id", "in", db.selectFrom("users").select("id").where("deleting_at", "is", null));
  if (viewerId !== undefined) update = update.where("user_id", "!=", viewerId);
  const result = await update.executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

export function setLike(
  db: AppDatabase,
  userId: string,
  input: { tuneId: string; liked: boolean },
) {
  const { tuneId, liked } = input;
  return write(
    db,
    async (tx) => {
      const tune = await published(tx, userId, tuneId);
      const existing = await tx
        .selectFrom("tune_likes")
        .select("tune_id")
        .where("tune_id", "=", tuneId)
        .where("user_id", "=", userId)
        .executeTakeFirst();
      const count = Number(tune.like_count);
      if (liked === Boolean(existing)) return { liked, likeCount: count };
      if (liked)
        await tx.insertInto("tune_likes").values({ tune_id: tuneId, user_id: userId }).execute();
      else
        await tx
          .deleteFrom("tune_likes")
          .where("tune_id", "=", tuneId)
          .where("user_id", "=", userId)
          .execute();
      const likeCount = Math.max(0, count + (liked ? 1 : -1));
      await tx
        .updateTable("tunes")
        .set({ like_count: likeCount })
        .where("id", "=", tuneId)
        .execute();
      return { liked, likeCount };
    },
    true,
  );
}

export function addComment(
  db: AppDatabase,
  user: UserProfile,
  input: { tuneId: string; body: string; requestId: string },
) {
  const { tuneId, body, requestId } = input;
  const id = createHash("sha256")
    .update(JSON.stringify([user.id, requestId]))
    .digest("base64url");
  return write(
    db,
    async (tx) => {
      await published(tx, user.id, tuneId);
      const prior = await tx
        .selectFrom("tune_comments")
        .select(["tune_id", "body", "user_id", "created_at", "deleted_at"])
        .where("id", "=", id)
        .executeTakeFirst();
      if (prior?.deleted_at) throw new ApiError("Comment already deleted", 410);
      if (prior && (prior.user_id !== user.id || prior.tune_id !== tuneId || prior.body !== body))
        throw new ApiError("Comment request already used", 409);
      const created = prior?.created_at ?? new Date();
      if (!prior) {
        await tx
          .insertInto("tune_comments")
          .values({
            id,
            tune_id: tuneId,
            user_id: user.id,
            body,
            created_at: created,
          })
          .execute();
        await tx
          .updateTable("tunes")
          .set((eb) => ({ comment_count: eb("comment_count", "+", 1) }))
          .where("id", "=", tuneId)
          .execute();
      }
      return {
        id,
        tuneId,
        body,
        author: { id: user.id, username: user.username, displayName: user.displayName },
        createdAt: toIsoString(created)!,
      };
    },
    true,
  );
}

export function deleteComment(db: AppDatabase, userId: string, id: string) {
  return write(db, async (tx) => {
    await lockAccount(tx, userId);
    const row = await tx
      .selectFrom("tune_comments")
      .innerJoin("tunes", "tunes.id", "tune_comments.tune_id")
      .select([
        "tunes.id",
        "tunes.user_id",
        "tune_comments.user_id as commenter",
        "tunes.comment_count",
      ])
      .where("tune_comments.id", "=", id)
      .where("tune_comments.deleted_at", "is", null)
      .where("tunes.status", "in", ["draft", "published"])
      .forUpdate()
      .executeTakeFirst();
    if (!row) return;
    if (row.user_id !== userId && row.commenter !== userId) throw new ApiError("Forbidden", 403);
    await tx
      .updateTable("tune_comments")
      .set({ body: "", deleted_at: new Date() })
      .where("id", "=", id)
      .execute();
    await tx
      .updateTable("tunes")
      .set({ comment_count: Math.max(0, Number(row.comment_count) - 1) })
      .where("id", "=", row.id)
      .execute();
  });
}
