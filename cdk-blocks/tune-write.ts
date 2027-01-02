import { ApiError } from "aws-cdk-blocks";
import { normalizeTagSlug, type TuneStatus, type UpdateTuneInput } from "../lib/validation/schemas";
import { hydrateTunes, tuneQuery } from "./catalog";
import type { MediaFiles } from "./files";
import { generateId } from "./api";
import { lockAccount, write, type AppDatabase } from "./db";

export async function replaceTags(tx: AppDatabase, tuneId: string, names: string[]) {
  const bySlug = new Map<string, string>();
  for (const name of names) {
    const slug = normalizeTagSlug(name);
    if (!bySlug.has(slug)) bySlug.set(slug, name);
  }
  await tx.deleteFrom("tune_tags").where("tune_id", "=", tuneId).execute();
  if (!bySlug.size) return;
  const rows = await tx
    .selectFrom("tags")
    .select(["id", "slug"])
    .where("slug", "in", [...bySlug.keys()])
    .execute();
  const ids = new Map(rows.map((row) => [row.slug, row.id]));
  const missing = [...bySlug.keys()]
    .filter((slug) => !ids.has(slug))
    .map((slug) => {
      const id = generateId();
      ids.set(slug, id);
      return { id, slug };
    });
  if (missing.length) await tx.insertInto("tags").values(missing).execute();
  await tx
    .insertInto("tune_tags")
    .values(
      [...bySlug].map(([slug, name], position) => ({
        tune_id: tuneId,
        tag_id: ids.get(slug)!,
        display_name: name,
        position,
      })),
    )
    .execute();
}

export interface TuneFields {
  title: string;
  description: string;
  tags: string[];
  status: TuneStatus;
}

export function updateTune(
  db: AppDatabase,
  files: MediaFiles,
  owner: string,
  input: UpdateTuneInput,
) {
  return write(
    db,
    async (tx) => {
      await lockAccount(tx, owner);
      const row = await tx
        .selectFrom("tunes")
        .select(["id", "published_at"])
        .where("id", "=", input.id)
        .where("user_id", "=", owner)
        .where("status", "in", ["draft", "published"])
        .forUpdate()
        .executeTakeFirst();
      if (!row) throw new ApiError("Tune not found", 404);
      const now = new Date();
      await tx
        .updateTable("tunes")
        .set({
          title: input.title,
          description: input.description,
          status: input.status,
          published_at: input.status === "published" && !row.published_at ? now : undefined,
          updated_at: now,
        })
        .where("id", "=", row.id)
        .execute();
      if (input.tags !== undefined) await replaceTags(tx, row.id, input.tags);
      const [updated] = await hydrateTunes(
        tx,
        await tuneQuery(tx).where("tunes.id", "=", row.id).execute(),
        owner,
        files,
      );
      return updated;
    },
    true,
  );
}
