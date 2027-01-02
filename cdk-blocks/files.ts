import { ApiError, FileBucket, type Scope } from "aws-cdk-blocks";
import { DEFAULT_SMF_LIMITS } from "../lib/midi";
import { MIDI_CONTENT_TYPE } from "../lib/validation/schemas";
import { generateId } from "./api";
import type { AppDatabase } from "./db";

export function createMediaFiles(scope: Scope, uploadOrigins: string[]) {
  return new FileBucket(scope, "media-files", {
    lifecycleRules: [{ prefix: "uploads/", expirationDays: 1 }],
    maxUploadBytes: DEFAULT_SMF_LIMITS.maxBytes,
    allowedContentTypes: [MIDI_CONTENT_TYPE, "image/png"],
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
}

export function checkMidiKey(key: string) {
  if (!/^midi\/[A-Za-z0-9_-]{24}\.mid$/.test(key)) throw new ApiError("Invalid MIDI key", 500);
  return key;
}

export function checkAvatarKey(key: string) {
  if (!/^avatars\/[A-Za-z0-9_-]{24}\.png$/.test(key)) throw new ApiError("Invalid avatar key", 500);
  return key;
}

export type MediaFiles = Pick<
  FileBucket,
  "get" | "getUrl" | "put" | "delete" | "listVersions" | "createUploadHandle" | "getFileHandle"
>;

function checkUploadKey(key: string) {
  if (!/^uploads\/[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9_-]{8,64}\.mid$/.test(key))
    throw new ApiError("Invalid upload key", 500);
  return key;
}

export function uploadKey(owner: string, uploadId: string) {
  return checkUploadKey(`uploads/${owner}/${uploadId}.mid`);
}

export async function prepareFile(db: AppDatabase, files: MediaFiles, body: Buffer) {
  // 要求ごとに別のキーを予約する。S3への書き込み後に処理が途絶えても回収対象が残る。
  const key = `midi/${generateId(18)}.mid`;
  await reserveFile(db, key);
  await files.put(key, body, { contentType: MIDI_CONTENT_TYPE, cacheControl: "private, no-store" });
  return key;
}

export async function reserveFile(db: AppDatabase, key: string) {
  await db
    .insertInto("file_cleanup")
    .values({
      file_key: key,
      due_at: new Date(Date.now() + 30 * 60_000),
    })
    .execute();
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

type DeletableFiles = Pick<FileBucket, "listVersions" | "delete">;

export async function purgeFile(files: DeletableFiles, key: string) {
  const versions = await files.listVersions(key);
  // 先に現行版を隠す。途中で止まっても過去の版が署名済みURLから見えないようにする。
  if (versions.some((v) => v.isCurrent)) await files.delete(key);
  for (const { versionId } of versions.slice(0, 32)) {
    await files.delete(key, { versionId });
  }
  return (await files.listVersions(key)).length === 0;
}

export async function collectFiles(
  db: AppDatabase,
  files: DeletableFiles,
  limit: number,
  kind: "midi" | "avatar",
) {
  const now = new Date();
  const due = await db
    .selectFrom("file_cleanup")
    .select("file_key")
    .where((eb) =>
      kind === "avatar"
        ? eb("file_key", "like", "avatars/%")
        : eb.or([eb("file_key", "like", "uploads/%"), eb("file_key", "like", "midi/%")]),
    )
    .where("due_at", "<=", now)
    .orderBy("due_at")
    .limit(limit)
    .execute();
  for (const { file_key } of due) {
    if (kind === "avatar") checkAvatarKey(file_key);
    else if (file_key.startsWith("uploads/")) checkUploadKey(file_key);
    else checkMidiKey(file_key);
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
