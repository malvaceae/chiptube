import { createHash } from "node:crypto";
import { ApiError } from "aws-cdk-blocks";
import { SmfParseError, extractPianoRollThumbnail, parseSmf } from "../lib/midi";
import { MIDI_CONTENT_TYPE, summarizeMidiUpload } from "../lib/validation/schemas";
import { generateId, generateTuneId } from "./api";
import { lockAccount, write, type AppDatabase } from "./db";
import { collectFiles, prepareFile, retainFile, uploadKey, type MidiFiles } from "./files";
import { replaceTags, type TuneFields } from "./tune-write";

const UPLOAD_SECONDS = 600;

export async function startUpload(
  db: AppDatabase,
  files: MidiFiles,
  owner: string,
  input: { fileSize: number },
) {
  await collectUploads(db, files);
  const uploadId = generateId(16);
  const key = uploadKey(owner, uploadId);
  const uploadHandle = await files.createUploadHandle(key, {
    contentType: MIDI_CONTENT_TYPE,
    contentLength: input.fileSize,
    expiresIn: UPLOAD_SECONDS,
  });
  const expiresAt = new Date(Date.now() + 1000 * UPLOAD_SECONDS);
  await write(db, async (tx) => {
    await lockAccount(tx, owner);
    await tx
      .insertInto("tune_uploads")
      .values({
        id: uploadId,
        user_id: owner,
        file_size: input.fileSize,
        content_type: MIDI_CONTENT_TYPE,
        expires_at: expiresAt,
        tune_id: null,
        fields_hash: null,
      })
      .execute();
    // PUT用の署名は取消後も期限内なら有効なので、失効後に全版を回収する。
    await tx
      .insertInto("file_cleanup")
      .values({ file_key: key, due_at: new Date(expiresAt.getTime() + 60_000) })
      .execute();
  });
  return { uploadId, uploadHandle };
}

function uploadQuery(db: AppDatabase, owner: string, id: string) {
  return db
    .selectFrom("tune_uploads")
    .selectAll()
    .where("user_id", "=", owner)
    .where("id", "=", id);
}

export function cancelUpload(db: AppDatabase, owner: string, id: string) {
  return write(db, async (tx) => {
    const upload = await uploadQuery(tx, owner, id).forUpdate().executeTakeFirst();
    if (upload?.tune_id) return { id: upload.tune_id };
    if (upload) await tx.deleteFrom("tune_uploads").where("id", "=", id).execute();
    return { id: null };
  });
}

type UploadRow = Awaited<ReturnType<ReturnType<typeof uploadQuery>["executeTakeFirst"]>>;

function checkUpload(upload: UploadRow, hash: string) {
  if (!upload) throw new ApiError("Upload not found", 404);
  if (upload.tune_id) {
    if (upload.fields_hash !== hash) throw new ApiError("Upload already finalized", 409);
  } else if (new Date(upload.expires_at).getTime() <= Date.now())
    throw new ApiError("Upload expired", 410);
  return upload;
}

export function inspectMidi(bytes: Uint8Array) {
  try {
    const song = parseSmf(bytes);
    const summary = summarizeMidiUpload(song);
    return {
      duration_ms: summary.durationMs,
      bpm: summary.initialBpm,
      track_count: summary.trackCount,
      note_count: summary.noteCount,
      thumbnail_json: JSON.stringify(extractPianoRollThumbnail(song)),
    };
  } catch (error) {
    if (error instanceof SmfParseError)
      throw new ApiError(`Invalid MIDI file: ${error.message}`, 400);
    throw error;
  }
}

export async function finishUpload(
  db: AppDatabase,
  files: MidiFiles,
  owner: string,
  input: TuneFields & { uploadId: string },
) {
  const { uploadId, title, description, tags, status } = input;
  const hash = createHash("sha256")
    .update(JSON.stringify([title, description, tags, status]))
    .digest("hex");
  const first = checkUpload(await uploadQuery(db, owner, uploadId).executeTakeFirst(), hash);
  if (first.tune_id) return { id: first.tune_id };
  const source = await files.get(uploadKey(owner, uploadId));
  if (!source) throw new ApiError("MIDI file not uploaded", 409);
  if (source.body.length !== first.file_size || source.contentType !== first.content_type)
    throw new ApiError("Upload does not match request", 400);
  const info = inspectMidi(source.body);
  const fileKey = await prepareFile(db, files, source.body);
  return write(
    db,
    async (tx) => {
      await lockAccount(tx, owner);
      const current = checkUpload(
        await uploadQuery(tx, owner, uploadId).forUpdate().executeTakeFirst(),
        hash,
      );
      if (current.tune_id) return { id: current.tune_id };
      const tuneId = generateTuneId();
      const now = new Date();
      await retainFile(tx, fileKey);
      await tx
        .insertInto("tunes")
        .values({
          id: tuneId,
          user_id: owner,
          title,
          description,
          status,
          midi_file_key: fileKey,
          ...info,
          published_at: status === "published" ? now : null,
          created_at: now,
          updated_at: now,
        })
        .execute();
      await replaceTags(tx, tuneId, tags);
      await tx
        .updateTable("tune_uploads")
        .set({ tune_id: tuneId, fields_hash: hash })
        .where("id", "=", uploadId)
        .execute();
      return { id: tuneId };
    },
    true,
  );
}

export async function collectUploads(db: AppDatabase, files: MidiFiles) {
  try {
    await expireUploads(db, 100);
    await collectFiles(db, files, 4);
  } catch {
    // 回収は新しい投稿と独立している。未完了のキーはDBに残して再試行する。
    console.error("Upload cleanup is pending");
  }
}

export async function expireUploads(db: AppDatabase, limit: number) {
  const now = new Date();
  const stale = await db
    .selectFrom("tune_uploads")
    .select("id")
    .where("expires_at", "<=", now)
    .where("tune_id", "is", null)
    .orderBy("expires_at")
    .limit(limit)
    .execute();
  if (stale.length)
    await db
      .deleteFrom("tune_uploads")
      .where(
        "id",
        "in",
        stale.map((row) => row.id),
      )
      .where("tune_id", "is", null)
      .execute();
}
