import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { simulateConflict } from "@aws-cdk-blocks/bb-database/testing";
import { Database, FileBucket, Scope } from "aws-cdk-blocks";
import { createKysely } from "../cdk-blocks/db";
import { hydrateTunes, tuneQuery } from "../cdk-blocks/catalog";
import { collectFiles, purgeFile, uploadKey } from "../cdk-blocks/files";
import { cancelUpload, expireUploads, finishUpload, startUpload } from "../cdk-blocks/uploads";
import { updateTune } from "../cdk-blocks/tune-write";
import { encodeSmf } from "../lib/midi";

// CDK Blocksのローカルエンジンは作業ディレクトリをデータの保存先とする。
const root = process.cwd();
const scratch = mkdtempDisposableSync(join(tmpdir(), "chiptube-api-"));
process.chdir(scratch.path);
after(() => {
  process.chdir(root);
  scratch.remove();
});

const scope = new Scope("chiptube-tests");
const store = new Database(scope, "db", { migrationsPath: join(root, "cdk-blocks/migrations/db") });
const db = createKysely(store);
const files = new FileBucket(scope, "midi-files", {
  maxUploadBytes: 2097152,
  allowedContentTypes: ["audio/midi"],
});
const midi = Buffer.from(
  encodeSmf({ format: 0, division: 480, tracks: [{ events: [], endTick: 600 }] }),
);
const fields = { title: "Test", description: "", status: "published" as const, tags: ["A", "Ｂ"] };

async function seedUser(id: string) {
  await db
    .insertInto("users")
    .values({
      id,
      oidc_user_id: "issuer:" + id,
      email: id + "@example.test",
      username: id,
      display_name: "Test",
    })
    .execute();
}

before(async () => {
  await seedUser("author");
  await seedUser("listener");
});

async function upload(owner = "author", body = midi) {
  const { uploadId } = await startUpload(db, files, owner, {
    fileSize: body.length,
    contentType: "audio/midi",
  });
  await files.put(uploadKey(owner, uploadId), body, { contentType: "audio/midi" });
  return { ...fields, uploadId };
}

function read(id: string) {
  return tuneQuery(db).where("tunes.id", "=", id).executeTakeFirstOrThrow();
}

const brokenTags = db.withPlugin({
  transformQuery({ node }) {
    if (node.kind === "InsertQueryNode" && node.into?.table.identifier.name === "tune_tags")
      throw new Error("Tag failure");
    return node;
  },
  async transformResult({ result }) {
    return result;
  },
});

test("publication is atomic with tags, protects the original and survives a lost response", async () => {
  const input = await upload();
  await assert.rejects(finishUpload(brokenTags, files, "author", input), /Tag failure/);
  assert.deepEqual(await tuneQuery(db).execute(), []);
  const [unused] = await db
    .selectFrom("file_cleanup")
    .selectAll()
    .where("file_key", "like", "tunes/%")
    .execute();
  assert.ok(await files.get(unused.file_key));
  const first = await finishUpload(db, files, "author", input);
  assert.deepEqual(await finishUpload(db, files, "author", input), first);
  assert.deepEqual(await cancelUpload(db, "author", input.uploadId), first);
  await assert.rejects(finishUpload(db, files, "author", { ...input, title: "Changed" }), {
    status: 409,
  });
  const existing = await read(first.id);
  assert.equal(existing.duration_ms, 625);
  const key = (
    await db
      .selectFrom("tunes")
      .select("midi_file_key")
      .where("id", "=", first.id)
      .executeTakeFirstOrThrow()
  ).midi_file_key;
  await db
    .updateTable("file_cleanup")
    .set({ due_at: new Date(0) })
    .execute();
  await collectFiles(db, files, 20);
  assert.equal(await files.get(unused.file_key), null);
  assert.equal(await files.get(uploadKey("author", input.uploadId)), null);
  assert.deepEqual((await files.get(key))?.body, midi);
  assert.deepEqual(await finishUpload(db, files, "author", input), first);
  await assert.rejects(
    updateTune(brokenTags, "author", {
      ...fields,
      id: first.id,
      title: "Changed",
      tags: ["new"],
      status: "draft",
    }),
    /Tag failure/,
  );
  const [tune] = await hydrateTunes(db, [await read(first.id)]);
  assert.equal(tune.title, fields.title);
  assert.equal(tune.status, "published");
  assert.deepEqual(
    tune.tags.map((x) => x.name),
    fields.tags,
  );
  await assert.rejects(updateTune(db, "listener", { ...fields, id: first.id }), { status: 404 });
});

test("concurrent finalizations converge on one tune even with commit conflicts", async () => {
  const input = await upload();
  const results = await Promise.all([
    finishUpload(db, files, "author", input),
    finishUpload(db, files, "author", input),
  ]);
  assert.deepEqual(results[0], results[1]);
  simulateConflict(store);
  await updateTune(db, "author", { ...fields, id: results[0].id, title: "Retry" });
  assert.equal((await read(results[0].id)).title, "Retry");
});

test("only the uploader can finish and cancellation blocks a late write", async () => {
  const input = await upload();
  await assert.rejects(finishUpload(db, files, "listener", input), { status: 404 });
  await cancelUpload(db, "listener", input.uploadId);
  const originalGet = files.get.bind(files);
  const paused = Object.create(files) as FileBucket;
  paused.get = async (key) => {
    const raw = await originalGet(key);
    await cancelUpload(db, "author", input.uploadId);
    return raw;
  };
  await assert.rejects(finishUpload(db, paused, "author", input), { status: 404 });
  await assert.rejects(finishUpload(db, files, "author", input), { status: 404 });
  const stale = await upload();
  await db
    .updateTable("tune_uploads")
    .set({ expires_at: new Date(0) })
    .where("id", "=", stale.uploadId)
    .execute();
  await assert.rejects(finishUpload(db, files, "author", stale), { status: 410 });
  await expireUploads(db, 10);
  await assert.rejects(finishUpload(db, files, "author", stale), { status: 404 });
  await assert.rejects(
    finishUpload(db, files, "author", await upload("author", Buffer.alloc(32))),
    { status: 400 },
  );
});

test("tag names belong to each tune, including private drafts", async () => {
  const a = await finishUpload(db, files, "author", {
    ...(await upload()),
    status: "draft",
    tags: ["Private Label", "C++"],
  });
  const b = await finishUpload(db, files, "listener", {
    ...(await upload("listener")),
    tags: ["private-label", "C#", "C", "c"],
  });
  const [draft, pub] = await hydrateTunes(db, [await read(a.id), await read(b.id)]);
  assert.deepEqual(
    draft.tags.map((x) => x.name),
    ["Private Label", "C++"],
  );
  assert.deepEqual(
    pub.tags.map((x) => x.name),
    ["private-label", "C#", "C"],
  );
});

test("purge removes all versions of the requested key only", async () => {
  const key = "uploads/versioned.mid";
  await files.put(key, midi, { contentType: "audio/midi" });
  await delay(5);
  await files.put(key, midi, { contentType: "audio/midi" });
  assert.equal((await files.listVersions(key)).length, 2);
  assert.equal(await purgeFile(files, key), true);
  assert.deepEqual(await files.listVersions(key), []);
  assert.equal(await purgeFile(files, key), true);
});

test("a public result never includes a tag added while withdrawing the tune", async () => {
  const { id } = await finishUpload(db, files, "author", await upload());
  const snapshot = await read(id);
  await updateTune(db, "author", { ...fields, id, tags: ["Private"], status: "draft" });
  const [published] = await hydrateTunes(db, [snapshot]);
  assert.deepEqual(published.tags, []);
  const [draft] = await hydrateTunes(db, [await read(id)]);
  assert.equal(draft.tags[0].name, "Private");
});
