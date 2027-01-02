import { ApiError } from "aws-cdk-blocks";
import { write, type AppDatabase } from "./db";
import { checkAvatarKey, checkMidiKey, purgeFile, type MediaFiles } from "./files";

// DSQLは1取引3,000行まで。明細2種類と、それぞれ異なる作品の集計行を更新しても収まる。
const BATCH = 400;

async function pruneTune(db: AppDatabase, owner: string, id: string) {
  return write(db, async (tx) => {
    const row = await tx
      .selectFrom("tunes")
      .select("id")
      .where("id", "=", id)
      .where("user_id", "=", owner)
      .where("status", "=", "deleting")
      .forUpdate()
      .executeTakeFirst();
    if (!row) return true;
    const likes = await tx
      .selectFrom("tune_likes")
      .select("user_id")
      .where("tune_id", "=", id)
      .limit(BATCH)
      .execute();
    const comments = await tx
      .selectFrom("tune_comments")
      .select("id")
      .where("tune_id", "=", id)
      .limit(BATCH)
      .execute();
    if (likes.length)
      await tx
        .deleteFrom("tune_likes")
        .where("tune_id", "=", id)
        .where(
          "user_id",
          "in",
          likes.map((x) => x.user_id),
        )
        .execute();
    if (comments.length)
      await tx
        .deleteFrom("tune_comments")
        .where(
          "id",
          "in",
          comments.map((x) => x.id),
        )
        .execute();
    if (likes.length === BATCH || comments.length === BATCH) return false;
    await tx.deleteFrom("tune_tags").where("tune_id", "=", id).execute();
    await tx.deleteFrom("tune_uploads").where("tune_id", "=", id).execute();
    await tx.deleteFrom("tunes").where("id", "=", id).execute();
    return true;
  });
}

export async function removeTune(db: AppDatabase, files: MediaFiles, owner: string, id: string) {
  const key = await write(db, async (tx) => {
    const row = await tx
      .selectFrom("tunes")
      .select(["user_id", "midi_file_key", "status"])
      .where("id", "=", id)
      .forUpdate()
      .executeTakeFirst();
    if (!row) return null;
    if (row.user_id !== owner) throw new ApiError("Tune not found", 404);
    if (row.status !== "deleting")
      await tx
        .updateTable("tunes")
        .set({ status: "deleting", updated_at: new Date() })
        .where("id", "=", id)
        .execute();
    return checkMidiKey(row.midi_file_key);
  });
  if (!key) return true;
  if (!(await purgeFile(files, key))) return false;
  return pruneTune(db, owner, id);
}

async function pruneContributions(tx: AppDatabase, id: string) {
  const likes = await tx
    .selectFrom("tune_likes")
    .select("tune_id")
    .where("user_id", "=", id)
    .limit(BATCH)
    .execute();
  const comments = await tx
    .selectFrom("tune_comments")
    .select(["id", "tune_id"])
    .where("user_id", "=", id)
    .limit(BATCH)
    .execute();
  const ids = [...new Set([...likes, ...comments].map((x) => x.tune_id))];
  if (!ids.length) return true;

  await tx.selectFrom("tunes").select("id").where("id", "in", ids).forUpdate().execute();
  if (likes.length)
    await tx
      .deleteFrom("tune_likes")
      .where("user_id", "=", id)
      .where(
        "tune_id",
        "in",
        likes.map((x) => x.tune_id),
      )
      .execute();
  if (comments.length)
    await tx
      .deleteFrom("tune_comments")
      .where(
        "id",
        "in",
        comments.map((x) => x.id),
      )
      .execute();

  await tx
    .updateTable("tunes")
    .set((eb) => ({
      like_count: eb
        .selectFrom("tune_likes")
        .select(eb.fn.countAll<number>().as("n"))
        .whereRef("tune_likes.tune_id", "=", "tunes.id"),
      comment_count: eb
        .selectFrom("tune_comments")
        .select(eb.fn.countAll<number>().as("n"))
        .whereRef("tune_comments.tune_id", "=", "tunes.id")
        .where("tune_comments.deleted_at", "is", null),
    }))
    .where("id", "in", ids)
    .execute();
  return likes.length < BATCH && comments.length < BATCH;
}

export async function removeAccount(db: AppDatabase, files: MediaFiles, id: string) {
  // lockAccountと競合させ、削除開始後の投稿や他作品への書き込みを防ぐ。
  await db
    .updateTable("users")
    .set({ deleting_at: new Date() })
    .where("id", "=", id)
    .where("deleting_at", "is", null)
    .execute();
  // 削除開始後は画像の差し替えができない。全版を消せるまで再開用にキーを残す。
  const user = await db
    .selectFrom("users")
    .select("avatar_key")
    .where("id", "=", id)
    .where("deleting_at", "is not", null)
    .executeTakeFirst();
  if (!user) return true;
  if (user.avatar_key) {
    if (!(await purgeFile(files, checkAvatarKey(user.avatar_key)))) return false;
    await db
      .updateTable("users")
      .set({ avatar_key: null })
      .where("id", "=", id)
      .where("deleting_at", "is not", null)
      .execute();
  }
  const tune = await db
    .selectFrom("tunes")
    .select("id")
    .where("user_id", "=", id)
    .limit(1)
    .executeTakeFirst();
  if (tune) {
    await removeTune(db, files, id, tune.id);
    return false;
  }
  return write(db, async (tx) => {
    const row = await tx
      .selectFrom("users")
      .select("id")
      .where("id", "=", id)
      .where("deleting_at", "is not", null)
      .forUpdate()
      .executeTakeFirst();
    if (!row) return true;
    if (!(await pruneContributions(tx, id))) return false;
    const uploads = await tx
      .selectFrom("tune_uploads")
      .select("id")
      .where("user_id", "=", id)
      .limit(BATCH)
      .execute();
    if (uploads.length)
      await tx
        .deleteFrom("tune_uploads")
        .where(
          "id",
          "in",
          uploads.map((x) => x.id),
        )
        .execute();
    if (uploads.length === BATCH) return false;
    await tx.deleteFrom("users").where("id", "=", id).execute();
    return true;
  });
}

export async function resumeRemoval(step: () => Promise<boolean>) {
  const deadline = Date.now() + 4_000;
  for (let i = 0; i < 12 && Date.now() < deadline; i++) {
    if (await step()) return { complete: true };
  }
  return { complete: false };
}
