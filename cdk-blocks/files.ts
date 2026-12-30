import { ApiError, type FileBucket } from "aws-cdk-blocks";
import { MIDI_CONTENT_TYPE } from "../lib/validation/schemas";
import { generateId } from "./api";
import type { AppDatabase } from "./db";

export type MidiFiles = Pick<
  FileBucket,
  "get" | "put" | "delete" | "listVersions" | "createUploadHandle" | "getFileHandle"
>;

export function uploadKey(owner: string, uploadId: string) {
  return `uploads/${owner}/${uploadId}.mid`;
}

export async function prepareFile(db: AppDatabase, files: MidiFiles, body: Buffer) {
  // 要求ごとに別のキーを予約する。S3への書き込み後に処理が途絶えても回収対象が残る。
  const key = `tunes/${generateId(18)}.mid`;
  await db
    .insertInto("file_cleanup")
    .values({
      file_key: key,
      due_at: new Date(Date.now() + 30 * 60_000),
    })
    .execute();
  await files.put(key, body, { contentType: MIDI_CONTENT_TYPE, cacheControl: "private, no-store" });
  return key;
}

export async function retainFile(tx: AppDatabase, key: string) {
  const result = await tx
    .deleteFrom("file_cleanup")
    .where("file_key", "=", key)
    .where("collecting", "=", false)
    .where("due_at", ">", new Date())
    .executeTakeFirst();
  if (result.numDeletedRows !== 1n) throw new ApiError("File reservation expired", 409);
}

export async function purgeFile(files: MidiFiles, key: string) {
  const versions = await files.listVersions(key);
  // 先に現行版を隠す。途中で止まっても過去の版が署名済みURLから見えないようにする。
  if (versions.some((v) => v.isCurrent)) await files.delete(key);
  for (const { versionId } of versions.slice(0, 32)) {
    await files.delete(key, { versionId });
  }
  return (await files.listVersions(key)).length === 0;
}

export async function collectFiles(db: AppDatabase, files: MidiFiles, limit: number) {
  const now = new Date();
  const due = await db
    .selectFrom("file_cleanup")
    .select("file_key")
    .where("due_at", "<=", now)
    .orderBy("due_at")
    .limit(limit)
    .execute();
  for (const { file_key } of due) {
    // DBで回収権を確定してからS3に触る。確定処理と同時になった場合は片方だけが成功する。
    const claim = await db
      .updateTable("file_cleanup")
      .set({ collecting: true, due_at: new Date(Date.now() + 300_000) })
      .where("file_key", "=", file_key)
      .where("due_at", "<=", now)
      .executeTakeFirst();
    if (!claim.numUpdatedRows) continue;
    if (await purgeFile(files, file_key)) {
      await db
        .deleteFrom("file_cleanup")
        .where("file_key", "=", file_key)
        .where("collecting", "=", true)
        .execute();
    }
  }
}
