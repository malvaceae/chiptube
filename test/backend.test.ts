import assert from "node:assert/strict";
import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { after, before, test } from "node:test";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { simulateConflict } from "@aws-cdk-blocks/bb-database/testing";
import { Auth, Database, FileBucket, Scope, Secret } from "aws-cdk-blocks";
import { Kysely } from "kysely";
import {
  lookupAccount,
  publicProfile,
  signInAccount,
  updateProfile,
  setAccountCookie,
} from "../cdk-blocks/accounts";
import { generateId } from "../cdk-blocks/api";
import { createKysely } from "../cdk-blocks/db";
import {
  describeTune,
  openTune,
  likedByMe,
  downloadTune,
  hydrateTunes,
  tuneQuery,
} from "../cdk-blocks/catalog";
import { createMediaFiles, collectFiles, purgeFile, uploadKey } from "../cdk-blocks/files";
import { cancelUpload, expireUploads, finishUpload, startUpload } from "../cdk-blocks/uploads";
import { addComment, deleteComment, setLike } from "../cdk-blocks/social";
import { countView } from "../cdk-blocks/views";
import { removeAccount, removeTune, resumeRemoval } from "../cdk-blocks/removal";
import { updateTune } from "../cdk-blocks/tune-write";
import { listTunes, listComments, relatedTunes } from "../cdk-blocks/lists";
import {
  MIDI_CONTENT_TYPE,
  cursorSchema,
  idSchema,
  relatedCursorSchema,
  updateProfileInputSchema,
  profileChangesSchema,
  AVATAR_SIZE,
} from "../lib/validation/schemas";
import { encodeSmf, tempoEvent } from "../lib/midi";

// CDK Blocksのローカルエンジンは作業ディレクトリをデータの保存先とする。
const root = process.cwd();
const scratch = mkdtempDisposableSync(join(tmpdir(), "chiptube-api-"));
process.chdir(scratch.path);
after(() => {
  process.chdir(root);
  scratch.remove();
});

// RPCハンドラーと同じスコープを一時ディレクトリ内に作る。
const scope = new Scope("chiptube");
const store = new Database(scope, "db", { migrationsPath: join(root, "cdk-blocks/migrations/db") });
const db = createKysely(store);
const files = createMediaFiles(scope, ["http://localhost:3000"]);
const midi = Buffer.from(
  encodeSmf({ format: 0, division: 480, tracks: [{ events: [], endTick: 600 }] }),
);
const fields = { title: "Test", description: "", status: "published" as const, tags: ["A", "Ｂ"] };

function publicFields({
  id,
  username,
  displayName,
  bio,
  avatar,
}: Awaited<ReturnType<typeof updateProfile>>) {
  return { id, username, displayName, bio, avatar };
}

async function seedUser(id: string) {
  await db
    .insertInto("users")
    .values({
      id,
      oidc_user_id: "issuer:" + id,
      account_key: "key-" + id,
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
  });
  await files.put(uploadKey(owner, uploadId), body, { contentType: MIDI_CONTENT_TYPE });
  return { ...fields, uploadId };
}

function read(id: string) {
  return tuneQuery(db).where("tunes.id", "=", id).executeTakeFirstOrThrow();
}

function storedTune(id: string) {
  return db
    .selectFrom("tunes")
    .select(["midi_file_key", "status"])
    .where("id", "=", id)
    .executeTakeFirstOrThrow();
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
    .where("file_key", "like", "midi/%")
    .execute();
  assert.ok(await files.get(unused.file_key));
  const first = await finishUpload(db, files, "author", input);
  assert.match(first.id, /^[A-Za-z0-9_-]{11}$/);
  const bytes = Buffer.from(first.id, "base64url");
  assert.equal(bytes.length, 8);
  assert.equal(bytes.toString("base64url"), first.id);
  assert.deepEqual(await finishUpload(db, files, "author", input), first);
  assert.deepEqual(await cancelUpload(db, "author", input.uploadId), first);
  await assert.rejects(finishUpload(db, files, "author", { ...input, title: "Changed" }), {
    status: 409,
  });
  const existing = await read(first.id);
  assert.equal(existing.duration_ms, 625);
  const key = (await storedTune(first.id)).midi_file_key;
  await db
    .updateTable("file_cleanup")
    .set({ due_at: new Date(0) })
    .execute();
  await collectFiles(db, files, 20, "midi");
  assert.equal(await files.get(unused.file_key), null);
  assert.equal(await files.get(uploadKey("author", input.uploadId)), null);
  assert.deepEqual((await files.get(key))?.body, midi);
  assert.deepEqual(await finishUpload(db, files, "author", input), first);
  await assert.rejects(
    updateTune(brokenTags, files, "author", {
      ...fields,
      id: first.id,
      title: "Changed",
      tags: ["new"],
      status: "draft",
    }),
    /Tag failure/,
  );
  const [tune] = await hydrateTunes(db, [await read(first.id)], "author");
  assert.equal(tune.createdAt, new Date(existing.created_at).toISOString());
  assert.equal(tune.title, fields.title);
  assert.equal(tune.status, "published");
  assert.deepEqual(
    tune.tags.map((x) => x.name),
    fields.tags,
  );
  await assert.rejects(updateTune(db, files, "listener", { ...fields, id: first.id }), {
    status: 404,
  });
});

test("a colliding draft ID is redrawn without replacing the published tune", async (t) => {
  const original = await finishUpload(db, files, "author", await upload());
  const saved = await storedTune(original.id);
  const input = { ...(await upload("listener")), status: "draft" as const };
  const next = Buffer.from([0xfb, 0xff, 1, 2, 3, 4, 5, 6]);
  const candidates = [Buffer.from(original.id, "base64url"), next];
  const randomBytes = crypto.randomBytes;
  t.mock.method(crypto, "randomBytes", (size: number) =>
    size === 8 ? candidates.shift() : randomBytes(size),
  );
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  const draft = await finishUpload(db, files, "listener", input);
  assert.match(draft.id, /^[A-Za-z0-9_-]{11}$/);
  assert.deepEqual(Buffer.from(draft.id, "base64url"), next);
  assert.deepEqual(await finishUpload(db, files, "listener", input), draft);
  assert.deepEqual(await storedTune(original.id), saved);
  assert.equal((await read(original.id)).author_id, "author");
  assert.equal((await read(draft.id)).author_id, "listener");
  assert.equal((await updateTune(db, files, "listener", { ...fields, id: draft.id })).id, draft.id);
});

test("existing tune links keep their length and case", async () => {
  for (const id of ["Ab_c-1234567", "ab_c-1234567", "Ab_c-12345678901234567"]) {
    await db
      .insertInto("tunes")
      .values({ id, user_id: "author", title: id, midi_file_key: `midi/${generateId(18)}.mid` })
      .execute();
    assert.equal((await describeTune(db, files, idSchema.parse(id)))?.tune?.title, id);
  }
});

test("keeps the initial SMF tempo through drafts, publication, edits and catalog reads", async () => {
  for (const us of [476190, 607595, 475719, 1, 0xffffff]) {
    const events = [tempoEvent(0, us), tempoEvent(240, 500000)];
    const body = Buffer.from(
      encodeSmf({ format: 0, division: 480, tracks: [{ events, endTick: 480 }] }),
    );
    const { id } = await finishUpload(db, files, "author", {
      ...(await upload("author", body)),
      status: "draft",
    });
    const bpm = 60_000_000 / us;
    assert.equal((await openTune(db, files, id, "author"))?.tune.bpm, bpm);
    const title = "Tempo " + us;
    await updateTune(db, files, "author", { ...fields, id, title });
    assert.equal((await describeTune(db, files, id))?.tune?.bpm, bpm);
    const page = await listTunes(db, files, { sort: "latest", query: title, limit: 10 });
    const item = page.items.find((tune) => tune.id === id);
    assert.ok(item);
    assert.equal(item.bpm, bpm);
    assert.deepEqual((await files.get((await storedTune(id)).midi_file_key))?.body, body);
  }
});

test("finalization checks the signed size and MIDI type before accepting the upload", async () => {
  const input = await upload();
  const key = uploadKey("author", input.uploadId);
  const source = await files.get(key);
  assert.ok(source);
  assert.equal(source.contentType, "audio/midi");
  const changed = Object.create(files) as FileBucket;
  for (const contentType of ["audio/x-midi", "application/octet-stream"]) {
    await assert.rejects(files.put(key, midi, { contentType }), /content type is not allowed/);
    changed.get = async () => ({ ...source, contentType });
    await assert.rejects(finishUpload(db, changed, "author", input), { status: 400 });
  }
  changed.get = async () => ({ ...source, contentType: "image/png" });
  await assert.rejects(finishUpload(db, changed, "author", input), { status: 400 });
  const shorter = Buffer.from(
    encodeSmf({ format: 0, division: 480, tracks: [{ events: [], endTick: 0 }] }),
  );
  assert.ok(shorter.length < source.body.length);
  changed.get = async () => ({ ...source, body: shorter });
  await assert.rejects(finishUpload(db, changed, "author", input), { status: 400 });
  const { id } = await finishUpload(db, files, "author", input);
  const [tune] = await hydrateTunes(db, [await read(id)]);
  assert.equal("trackCount" in tune, false);
  assert.equal("noteCount" in tune, false);
  const saved = await files.get((await storedTune(id)).midi_file_key);
  assert.equal(saved?.contentType, MIDI_CONTENT_TYPE);
});

test("concurrent finalizations converge on one tune even with commit conflicts", async () => {
  const input = await upload();
  const results = await Promise.all([
    finishUpload(db, files, "author", input),
    finishUpload(db, files, "author", input),
  ]);
  assert.deepEqual(results[0], results[1]);
  simulateConflict(store);
  await updateTune(db, files, "author", { ...fields, id: results[0].id, title: "Retry" });
  assert.equal((await read(results[0].id)).title, "Retry");
});

test("only the uploader can finish and cancellation blocks a late write", async () => {
  const input = await upload();
  await assert.rejects(finishUpload(db, files, "listener", input), { status: 404 });
  await cancelUpload(db, "listener", input.uploadId);
  let cancelledDuringRead = false;
  const paused = Object.create(files) as FileBucket;
  paused.get = async (key) => {
    assert.equal(key, uploadKey("author", input.uploadId));
    const raw = await files.get(key);
    await cancelUpload(db, "author", input.uploadId);
    cancelledDuringRead = true;
    return raw;
  };
  await assert.rejects(finishUpload(db, paused, "author", input), { status: 404 });
  assert.ok(cancelledDuringRead, "a listener must not be able to cancel the author's upload");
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
  const other = key + ".backup";
  await files.put(other, midi, { contentType: "audio/midi" });
  await files.put(key, midi, { contentType: "audio/midi" });
  await delay(5);
  await files.put(key, midi, { contentType: "audio/midi" });
  assert.equal((await files.listVersions(key)).length, 2);
  assert.equal(await purgeFile(files, key), true);
  assert.deepEqual(await files.listVersions(key), []);
  assert.equal(await purgeFile(files, key), true);
  assert.deepEqual((await files.get(other))?.body, midi);
});

test("visibility and metadata edits preserve each other and require ownership", async () => {
  const input = await upload();
  const { id } = await finishUpload(db, files, "author", input);
  const initial = await read(id);
  const change = { id, status: "published" } as const;
  await updateTune(db, files, "author", {
    id,
    status: "draft",
    title: "Revised",
    description: "",
    tags: ["New"],
  });
  await assert.rejects(updateTune(db, files, "listener", change), { status: 404 });
  const renamed = await updateTune(db, files, "author", { id, title: "Renamed" });
  assert.equal(renamed.status, "draft");
  assert.deepEqual(await finishUpload(db, files, "author", input), { id });
  assert.equal((await read(id)).status, "draft");
  const published = await updateTune(db, files, "author", change);
  assert.equal(published.status, "published");
  assert.ok(initial.published_at);
  assert.equal(published.publishedAt, new Date(initial.published_at).toISOString());
  assert.equal(published.title, "Renamed");
  assert.equal(published.description, "");
  assert.deepEqual(
    published.tags.map((tag) => tag.name),
    ["New"],
  );
});

test("a public result never includes a tag added while withdrawing the tune", async () => {
  const { id } = await finishUpload(db, files, "author", await upload());
  const snapshot = await read(id);
  await updateTune(db, files, "author", { ...fields, id, tags: ["Private"], status: "draft" });
  const [published] = await hydrateTunes(db, [snapshot]);
  assert.deepEqual(published.tags, []);
  const [draft] = await hydrateTunes(db, [await read(id)]);
  assert.equal(draft.tags[0].name, "Private");
});

function identity(name: string, verified: unknown = true, hd?: string) {
  return {
    userSub: "https://accounts.google.com:" + name,
    claims: {
      iss: "https://accounts.google.com",
      sub: name,
      email: name + "@example.test",
      email_verified: verified,
      hd,
    },
  };
}

test("Google picture stays private and independent of atomic avatar edits", async (ctx) => {
  const login = identity("photographer");
  const first = "https://private.example.test/first";
  const key = await signInAccount(db, { ...login, attributes: { picture: first } });
  const user = (await lookupAccount(db, login.userSub, key))!;
  const stored = () =>
    db
      .selectFrom("users")
      .select(["google_picture_url", "avatar_key"])
      .where("id", "=", user.id)
      .executeTakeFirst();
  assert.deepEqual(await stored(), { google_picture_url: first, avatar_key: null });
  assert.ok(!JSON.stringify(user).includes(first));
  const avatar = {
    format: "rgba8" as const,
    pixels: Buffer.alloc(AVATAR_SIZE ** 2 * 4, 255).toString("base64"),
  };
  for (const invalid of [
    { ...avatar, format: "svg" },
    { ...avatar, pixels: "abc" },
    { ...avatar, pixels: avatar.pixels + "AAAA" },
    { ...avatar, key: "uploads/other" },
    first,
  ])
    assert.equal(profileChangesSchema.safeParse({ avatar: invalid }).success, false);
  assert.equal(
    profileChangesSchema.safeParse({ google_picture_url: first, bio: "new" }).success,
    false,
  );
  await assert.rejects(
    updateProfile(db, files, user.id, {
      avatar: { ...avatar, pixels: avatar.pixels.replace(/==$/, "AA") },
    }),
    { status: 400 },
  );
  const saved = await updateProfile(db, files, user.id, profileChangesSchema.parse({ avatar }));
  const key1 = (await stored())!.avatar_key!;
  assert.match(key1, /^avatars\/[A-Za-z0-9_-]{24}\.png$/);
  const matches = (url: string | null | undefined, key: string) =>
    !!url && new URL(url).pathname.endsWith("/" + key) && !!new URL(url).search;
  assert.ok(matches(saved.avatar, key1));
  const png = await files.get(key1);
  assert.equal(png?.contentType, "image/png");
  assert.equal(png?.body.readUInt32BE(16), AVATAR_SIZE);
  assert.equal(png?.body.readUInt32BE(20), AVATAR_SIZE);
  const visible = await publicProfile(db, files, user.username);
  assert.ok(matches(visible?.avatar, key1));
  assert.ok(!("avatar_key" in visible!));
  assert.deepEqual({ ...visible, avatar: null }, { ...publicFields(saved), avatar: null });
  const { id } = await finishUpload(db, files, user.id, await upload(user.id));
  const row = await read(id);
  const signing = ctx.mock.method(files, "getUrl");
  const [tune, duplicate] = await hydrateTunes(db, [row, row], undefined, files);
  assert.ok(matches(tune.author.avatar, key1));
  assert.ok(tune.author.avatar === duplicate.author.avatar);
  assert.equal(signing.mock.callCount(), 1);
  assert.equal(signing.mock.calls[0].arguments[1]?.expiresIn, 3600);
  assert.ok(!JSON.stringify(tune).includes(first));
  assert.ok(!JSON.stringify(tune).includes("data:image/"));
  signing.mock.restore();
  const second = "https://private.example.test/second";
  await signInAccount(db, { ...login, attributes: { picture: second } });
  assert.deepEqual(await stored(), { google_picture_url: second, avatar_key: key1 });
  await assert.rejects(updateProfile(db, files, user.id, { username: "author", avatar: null }), {
    status: 409,
  });
  await assert.rejects(updateProfile(db, files, user.id, { username: "author", avatar }), {
    status: 409,
  });
  const unused = await db
    .selectFrom("file_cleanup")
    .select("file_key")
    .where("file_key", "like", "avatars/%")
    .executeTakeFirstOrThrow();
  assert.notEqual(unused.file_key, key1);
  await db
    .updateTable("file_cleanup")
    .set({ due_at: new Date(0) })
    .where("file_key", "=", unused.file_key)
    .execute();
  await collectFiles(db, files, 10, "midi");
  assert.ok(await files.get(unused.file_key));
  await collectFiles(db, files, 10, "avatar");
  assert.equal(await files.get(unused.file_key), null);
  assert.equal((await stored())?.avatar_key, key1);
  assert.ok(await files.get(key1));
  const replacement = await updateProfile(db, files, user.id, {
    avatar: { ...avatar, pixels: Buffer.alloc(AVATAR_SIZE ** 2 * 4).toString("base64") },
  });
  const key2 = (await stored())!.avatar_key!;
  assert.notEqual(key2, key1);
  assert.ok(matches(replacement.avatar, key2));
  assert.deepEqual(await files.listVersions(key1), []);
  assert.equal((await updateProfile(db, files, user.id, { avatar: null })).avatar, null);
  assert.deepEqual(await stored(), { google_picture_url: second, avatar_key: null });
  assert.deepEqual(await files.listVersions(key2), []);
  await updateProfile(db, files, user.id, { avatar });
  const key3 = (await stored())!.avatar_key!;
  await signInAccount(db, { ...login, attributes: { picture: "data:image/png;base64,AAAA" } });
  assert.deepEqual(await stored(), { google_picture_url: null, avatar_key: key3 });
  const broken = Object.create(files) as FileBucket;
  broken.delete = async () => {
    throw new Error("offline");
  };
  await assert.rejects(removeAccount(db, broken, user.id), /offline/);
  assert.equal((await stored())?.avatar_key, key3);
  assert.equal(await publicProfile(db, files, user.username), null);
  assert.equal((await lookupAccount(db, login.userSub, key, true, files))?.avatar, null);
  assert.ok((await resumeRemoval(() => removeAccount(db, files, user.id))).complete);
  assert.deepEqual(await files.listVersions(key3), []);
  assert.equal(await stored(), undefined);
});

test("concurrent avatar replacements keep the committed object out of cleanup", async () => {
  const owner = "portrait-race";
  await seedUser(owner);
  const changes = (byte: number) => ({
    avatar: {
      format: "rgba8" as const,
      pixels: Buffer.alloc(AVATAR_SIZE ** 2 * 4, byte).toString("base64"),
    },
  });
  const saved = await Promise.all(
    [1, 2].map((value) => updateProfile(db, files, owner, changes(value))),
  );
  const keys = saved.map(({ avatar }) => new URL(avatar!).pathname.split("/").slice(-2).join("/"));
  const { avatar_key } = await db
    .selectFrom("users")
    .select("avatar_key")
    .where("id", "=", owner)
    .executeTakeFirstOrThrow();
  assert.ok(avatar_key && keys.includes(avatar_key));
  assert.ok(await files.get(avatar_key));
  assert.deepEqual(await files.listVersions(keys.find((key) => key !== avatar_key)!), []);
  let abandoned = "";
  const failed = Object.create(files) as FileBucket;
  failed.put = async (...args) => {
    abandoned = args[0];
    await files.put(...args);
    throw new Error("lost PUT response");
  };
  await assert.rejects(updateProfile(db, failed, owner, changes(3)), /lost PUT response/);
  assert.ok(await files.get(abandoned));
  await db
    .updateTable("file_cleanup")
    .set({ due_at: new Date(0) })
    .where("file_key", "like", "avatars/%")
    .execute();
  await collectFiles(db, files, 10, "avatar");
  assert.deepEqual(await files.listVersions(abandoned), []);
  assert.ok(await files.get(avatar_key));
  assert.ok((await publicProfile(db, files, owner))?.avatar?.includes(avatar_key));
  assert.equal(await removeAccount(db, files, owner), true);
});

test("expired avatar writes and interrupted cleanup never remove the current picture", async (ctx) => {
  const owner = "portrait-retry";
  await seedUser(owner);
  const avatar = {
    format: "rgba8" as const,
    pixels: Buffer.alloc(AVATAR_SIZE ** 2 * 4).toString("base64"),
  };
  const saved = await updateProfile(db, files, owner, { avatar });
  const original = new URL(saved.avatar!).pathname.split("/").slice(-2).join("/");
  const late = Object.create(files) as FileBucket;
  late.put = async (...args) => {
    const result = await files.put(...args);
    await db
      .updateTable("file_cleanup")
      .set({ due_at: new Date(0) })
      .where("file_key", "=", args[0])
      .execute();
    await collectFiles(db, files, 4, "avatar");
    return result;
  };
  await assert.rejects(updateProfile(db, late, owner, { avatar }), { status: 409 });
  assert.ok((await publicProfile(db, files, owner))?.avatar?.includes(original));
  const interrupted = Object.create(files) as FileBucket;
  interrupted.delete = async () => {
    throw new Error("offline");
  };
  const warning = ctx.mock.method(console, "error", () => {});
  const replacement = await updateProfile(db, interrupted, owner, { avatar });
  assert.equal(warning.mock.callCount(), 1);
  warning.mock.restore();
  assert.ok(await files.get(original));
  await db
    .updateTable("file_cleanup")
    .set({ due_at: new Date(0) })
    .where("file_key", "=", original)
    .execute();
  await updateProfile(db, files, owner, { bio: "next" });
  assert.deepEqual(await files.listVersions(original), []);
  const current = new URL(replacement.avatar!).pathname.split("/").slice(-2).join("/");
  assert.ok(await files.get(current));
  assert.equal(await removeAccount(db, files, owner), true);
});

test("a mismatched storage key cannot sign or delete another media type", async () => {
  assert.throws(() => uploadKey("../avatars", "abc12345"), /Invalid upload key/);
  const owner = "portrait-isolation";
  await seedUser(owner);
  const { id } = await finishUpload(db, files, owner, await upload(owner));
  const midiKey = (await storedTune(id)).midi_file_key;
  assert.match(midiKey, /^midi\/[A-Za-z0-9_-]{24}\.mid$/);
  await updateProfile(db, files, owner, {
    avatar: { format: "rgba8", pixels: Buffer.alloc(AVATAR_SIZE ** 2 * 4).toString("base64") },
  });
  const { avatar_key } = await db
    .selectFrom("users")
    .select("avatar_key")
    .where("id", "=", owner)
    .executeTakeFirstOrThrow();
  assert.ok(avatar_key);
  await db.updateTable("tunes").set({ midi_file_key: avatar_key }).where("id", "=", id).execute();
  await assert.rejects(openTune(db, files, id), /Invalid MIDI key/);
  await assert.rejects(downloadTune(db, files, id), /Invalid MIDI key/);
  await assert.rejects(removeTune(db, files, owner, id), /Invalid MIDI key/);
  assert.ok(await files.get(avatar_key));
  await db.updateTable("tunes").set({ midi_file_key: midiKey }).where("id", "=", id).execute();
  await db.updateTable("users").set({ avatar_key: midiKey }).where("id", "=", owner).execute();
  await assert.rejects(publicProfile(db, files, owner), /Invalid avatar key/);
  await assert.rejects(updateProfile(db, files, owner, { avatar: null }), /Invalid avatar key/);
  await assert.rejects(removeAccount(db, files, owner), /Invalid avatar key/);
  assert.deepEqual((await files.get(midiKey))?.body, midi);
  await db.updateTable("users").set({ avatar_key }).where("id", "=", owner).execute();
  assert.ok((await resumeRemoval(() => removeAccount(db, files, owner))).complete);
});

test("reading a session cannot create an account or restore a deleted one", async () => {
  const id = identity("registration");
  assert.equal(await lookupAccount(db, id.userSub, null), null);
  const key = await signInAccount(db, id);
  assert.equal(await signInAccount(db, id), key);
  const user = await lookupAccount(db, id.userSub, key);
  assert.ok(user);
  assert.doesNotMatch(user.username, /registration/);
  assert.doesNotMatch(user.displayName, /registration/);
  assert.ok(updateProfileInputSchema.safeParse(user).success);
  assert.equal(await lookupAccount(db, id.userSub, "invalid"), null);
  assert.equal(await lookupAccount(db, "wrong", key), null);
  const headers = new Headers();
  setAccountCookie(headers, "production", key);
  assert.match(
    headers.getSetCookie()[0],
    /^__Host-ct_account=.+; Path=\/; HttpOnly; SameSite=Lax; Secure;/,
  );
  const renamed = await updateProfile(db, files, user.id, {
    username: "renamed",
    displayName: "Composer",
    bio: "new",
  });
  assert.ok(renamed.createdAt);
  assert.equal(await publicProfile(db, files, user.username), null);
  assert.deepEqual(await publicProfile(db, files, "renamed"), publicFields(renamed));
  const changed = await updateProfile(db, files, user.id, { bio: "second tab" });
  assert.deepEqual(changed, { ...renamed, bio: "second tab" });
  assert.equal((await lookupAccount(db, id.userSub, key))?.username, "renamed");
  await seedUser("claimant");
  const claimed = await updateProfile(db, files, "claimant", { username: user.username });
  assert.deepEqual(await publicProfile(db, files, user.username), publicFields(claimed));
  assert.deepEqual(await publicProfile(db, files, "renamed"), publicFields(changed));
});

test("reusing a username leaves tunes, comments and edit rights with the original account", async () => {
  await seedUser("original");
  await seedUser("successor");
  const owner = (await publicProfile(db, files, "original"))!;
  const { id } = await finishUpload(db, files, owner.id, await upload(owner.id));
  await addComment(db, owner, { tuneId: id, requestId: "original1", body: "Test" });
  const renamed = await updateProfile(db, files, owner.id, { username: "new-name" });
  assert.equal(await publicProfile(db, files, "original"), null);
  await updateProfile(db, files, "successor", { username: "original" });
  assert.equal((await publicProfile(db, files, "original"))?.id, "successor");
  const [tune] = await hydrateTunes(db, [await read(id)]);
  assert.equal(tune.author.id, owner.id);
  assert.equal(tune.author.username, renamed.username);
  const comments = await listComments(db, id, undefined, { limit: 1 });
  assert.deepEqual(comments.items[0].author, tune.author);
  await assert.rejects(updateTune(db, files, "successor", { id, title: "Changed" }), {
    status: 404,
  });
});

test("only one concurrent claim succeeds and the other profile stays intact", async () => {
  const ids = ["first-claim", "second-claim"];
  for (const id of ids) await seedUser(id);
  const before = await Promise.all(ids.map((id) => publicProfile(db, files, id)));
  const results = await Promise.allSettled(
    ids.map((id) =>
      updateProfile(db, files, id, { username: "shared", displayName: "Changed", bio: id }),
    ),
  );
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  for (const [i, result] of results.entries()) {
    if (result.status === "rejected") {
      assert.equal(result.reason.status, 409);
      assert.deepEqual(await publicProfile(db, files, ids[i]), before[i]);
    } else {
      assert.equal(await publicProfile(db, files, ids[i]), null);
      assert.deepEqual(await publicProfile(db, files, "shared"), publicFields(result.value));
      assert.deepEqual(
        await updateProfile(db, files, ids[i], { username: "shared", bio: "edited" }),
        {
          ...result.value,
          bio: "edited",
        },
      );
    }
  }
});

test("registration redraws a generated username already in use", async (t) => {
  await seedUser("composer-000000000000");
  const candidates = [Buffer.alloc(6), Buffer.alloc(6, 1)];
  const randomBytes = crypto.randomBytes;
  t.mock.method(crypto, "randomBytes", (size: number) =>
    size === 6 ? candidates.shift() : randomBytes(size),
  );
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const login = identity("redraw");
  const key = await signInAccount(db, login);
  assert.equal((await lookupAccount(db, login.userSub, key))?.username, "composer-010101010101");
  assert.equal(
    (await publicProfile(db, files, "composer-000000000000"))?.id,
    "composer-000000000000",
  );
});

test("registration requires a verified email and concurrent sign-ins keep the same key", async () => {
  for (const verified of [false, "true", null]) {
    await assert.rejects(signInAccount(db, identity("new-user", verified)), { status: 403 });
  }
  const id = identity("new-user");
  const keys = await Promise.all([signInAccount(db, id), signInAccount(db, id)]);
  assert.match(keys[0], /^[A-Za-z0-9_-]{43}$/);
  assert.equal(keys[0], keys[1]);
});

test("an imported account keeps its owner and key across email changes", async () => {
  const owner = identity("imported");
  await db
    .insertInto("users")
    .values({
      id: "imported",
      username: "initial",
      display_name: "Test",
      email: owner.claims.email,
      oidc_user_id: owner.userSub,
      account_key: "imported-key",
    })
    .execute();
  const other = identity("other", true, "example.test");
  other.claims.email = owner.claims.email;
  await assert.rejects(signInAccount(db, other), { status: 409 });
  assert.equal(await lookupAccount(db, other.userSub, "imported-key"), null);
  const picture = "https://private.example.test/imported";
  assert.equal(await signInAccount(db, { ...owner, attributes: { picture } }), "imported-key");
  assert.deepEqual(
    await db
      .selectFrom("users")
      .select(["google_picture_url", "display_name"])
      .where("id", "=", "imported")
      .executeTakeFirst(),
    { google_picture_url: picture, display_name: "Test" },
  );
  owner.claims.email = "listener@example.test";
  const key = await signInAccount(db, owner);
  assert.equal(key, "imported-key");
  assert.equal((await lookupAccount(db, owner.userSub, key))?.id, "imported");
  await assert.rejects(signInAccount(db, other), { status: 409 });
});

test("like lookup checks visibility and viewer without changing counts", async () => {
  const { id } = await finishUpload(db, files, "author", await upload());
  assert.equal(await likedByMe(db, "missing", "listener"), null);
  assert.equal(await likedByMe(db, id, "listener"), false);
  await setLike(db, "listener", { tuneId: id, liked: true });
  assert.equal(await likedByMe(db, id, "listener"), true);
  assert.equal(await likedByMe(db, id, "author"), false);
  assert.equal((await openTune(db, files, id, "listener"))?.likedByMe, true);
  assert.equal((await openTune(db, files, id))?.likedByMe, false);
  await updateTune(db, files, "author", { id, status: "draft" });
  assert.equal(await likedByMe(db, id, "listener"), null);
  assert.equal(await likedByMe(db, id, "author"), false);
  const row = await read(id);
  assert.equal(Number(row.play_count), 0);
  assert.equal(Number(row.like_count), 1);
});

const viewKey = crypto.randomBytes(32).toString("base64url");

function view(id: string, accountId: string) {
  return countView(db, id, viewKey, { accountId });
}

test("views atomically replace only the last viewer of a public tune by an active author", async () => {
  const subject = identity("performer");
  const key = await signInAccount(db, subject);
  const owner = await lookupAccount(db, subject.userSub, key);
  const listener = await lookupAccount(db, "issuer:listener", "key-listener");
  assert.ok(owner && listener);
  const { id } = await finishUpload(db, files, owner.id, await upload(owner.id));
  assert.equal(await view(id, owner.id), undefined);
  assert.equal(Number((await read(id)).play_count), 0);
  const results = await Promise.all(Array.from({ length: 8 }, () => view(id, listener.id)));
  assert.deepEqual(
    results.filter((n) => n !== undefined),
    [1],
  );
  assert.equal(await view(id, owner.id), undefined);
  assert.equal(await view(id, listener.id), undefined);
  assert.equal(await view(id, "author"), 2);
  assert.equal(await view(id, listener.id), 3);
  const other = await finishUpload(db, files, owner.id, await upload(owner.id));
  assert.equal(await view(other.id, listener.id), 1);
  const markers = await db
    .selectFrom("tunes")
    .select("last_viewer")
    .where("id", "in", [id, other.id])
    .execute();
  assert.ok(markers.every((row) => row.last_viewer?.length === 43));
  assert.notEqual(markers[0].last_viewer, markers[1].last_viewer);
  await db
    .updateTable("users")
    .set({ deleting_at: new Date() })
    .where("id", "=", owner.id)
    .execute();
  assert.equal(await view(id, "author"), undefined);
  const active = await finishUpload(db, files, "author", await upload());
  assert.equal(await view(active.id, owner.id), undefined);
  const row = await db
    .selectFrom("tunes")
    .select("play_count")
    .where("id", "=", id)
    .executeTakeFirstOrThrow();
  assert.equal(Number(row.play_count), 3);
});

test("watch RPC verifies guest cookies and the current account and isolates count failures", async (t) => {
  const { handler } = await import("../cdk-blocks/index.handler");
  const { id } = await finishUpload(db, files, "author", await upload());
  await db
    .updateTable("tunes")
    .set({ play_count: 42, duration_ms: 0 })
    .where("id", "=", id)
    .execute();
  function rpc(method: string, params: unknown[], cookie = "", httpMethod = "POST") {
    return handler({
      httpMethod,
      path: "/cdk-blocks/api/" + method.split(".")[0],
      headers: { host: "localhost", "content-type": "application/json", cookie },
      body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }),
      isBase64Encoded: false,
    });
  }
  const watch = [id, null, "watch"];
  async function open(cookie: string, params = watch) {
    const response = await rpc("tunes.open", params, cookie);
    assert.equal(response.headers["cache-control"], "private, no-store");
    const { result } = JSON.parse(response.body);
    assert.ok(result?.midiFileHandle);
    assert.ok(!("last_viewer" in result.tune));
    assert.equal(response.multiValueHeaders["Set-Cookie"].length, 0);
    return result.tune.playCount;
  }
  async function issue(cookie = "") {
    const response = await rpc("users.me", [], cookie);
    assert.equal(JSON.parse(response.body).result, null);
    assert.equal(response.headers["cache-control"], "private, no-store");
    const values = response.multiValueHeaders?.["Set-Cookie"];
    assert.equal(values?.length, 1);
    const [pair, ...attrs] = values[0].split("; ");
    assert.deepEqual(attrs, ["Path=/", "HttpOnly", "Secure", "SameSite=Lax", "Max-Age=2592000"]);
    assert.ok(pair.startsWith("__Host-ct_viewer="));
    return pair as string;
  }
  const guest = await issue();
  const invalid = guest.slice(0, -1) + (guest.endsWith("A") ? "B" : "A");
  assert.equal((await rpc("users.me", [], guest)).multiValueHeaders["Set-Cookie"].length, 0);
  assert.ok((await issue(invalid)) !== guest);
  assert.equal((await rpc("tunes.open", watch, guest, "GET")).statusCode, 405);
  assert.equal(JSON.parse((await rpc("tunes.get", [id], guest)).body).result.tune.playCount, 42);
  assert.equal(await open(guest, [id, null]), 42);
  assert.equal(await open(""), 42);
  assert.equal(await open(invalid), 42);
  assert.equal(await open(guest + "; " + guest), 42);
  const expired = Date.now() + 31 * 86400_000;
  const clock = t.mock.method(Date, "now", () => expired);
  assert.equal(await open(guest), 42);
  assert.ok((await issue(guest)) !== guest);
  clock.mock.restore();
  assert.equal(await open(guest), 43);
  assert.equal(await open(guest), 43);
  const key = new Secret(scope, "view-key", { allowRuntimeWrite: true });
  await key.put(crypto.randomBytes(32).toString("base64url"));
  assert.equal(await open(guest), 43);
  const replacement = await issue(guest);
  assert.ok(replacement !== guest);
  assert.equal(await open(replacement), 44);
  const warn = t.mock.method(console, "warn", () => {});
  const failure = t.mock.method(Kysely.prototype, "updateTable", () => {
    throw new Error("Update unavailable");
  });
  assert.equal(await open(await issue()), 44);
  failure.mock.restore();
  assert.equal(warn.mock.callCount(), 1);

  let account = "author";
  const identity = async () => ({ userSub: "issuer:" + account });
  t.mock.method(Auth.prototype, "getCurrentUser", identity);
  t.mock.method(Auth.prototype, "requireAuth", identity);
  const signedIn = () => replacement + "; ct_account=key-" + account;
  assert.equal(await open(signedIn(), [id, account, "watch"]), 44);
  assert.equal(await open(replacement + "; ct_account=wrong-key"), 44);
  assert.equal(warn.mock.callCount(), 2);
  account = "listener";
  assert.equal(await open(signedIn(), [id, account, "watch"]), 45);
  assert.equal(await open(signedIn()), 45);
  account = "author";
  assert.equal(await open(signedIn()), 45);
  const errors = t.mock.method(console, "error", () => {});
  const mismatch = await rpc("tunes.open", [id, "listener", "watch"], signedIn());
  assert.ok(JSON.parse(mismatch.body).error);
  assert.ok(JSON.parse((await rpc("tunes.open", [id, null, "other"], replacement)).body).error);
  errors.mock.restore();
  await updateTune(db, files, "author", { id, status: "draft" });
  assert.equal(await open(signedIn(), [id, account, "watch"]), 45);
  assert.equal(JSON.parse((await rpc("tunes.open", watch, signedIn())).body).result, null);
  assert.equal(Number((await read(id)).play_count), 45);
});

test("likes express a target state and comment IDs survive lost responses", async () => {
  const { id } = await finishUpload(db, files, "author", await upload());
  const input = { tuneId: id, liked: true };
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await setLike(db, "listener", input), { liked: true, likeCount: 1 });
  const me = (await publicProfile(db, files, "listener"))!;
  const comment = { tuneId: id, body: "Comment", requestId: "message01" };
  const first = await addComment(db, me, comment);
  assert.deepEqual(await addComment(db, me, comment), first);
  assert.equal(Number((await read(id)).comment_count), 1);
  await assert.rejects(addComment(db, me, { ...comment, body: "Changed" }), { status: 409 });
  await seedUser("third");
  await assert.rejects(deleteComment(db, "third", first.id), { status: 403 });
  await deleteComment(db, "author", first.id);
  await deleteComment(db, "author", first.id);
  assert.equal(Number((await read(id)).comment_count), 0);
  await assert.rejects(addComment(db, me, comment), { status: 410 });
  assert.equal(Number((await read(id)).comment_count), 0);
  assert.equal(
    (
      await db
        .selectFrom("tune_comments")
        .select("body")
        .where("id", "=", first.id)
        .executeTakeFirstOrThrow()
    ).body,
    "",
  );
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await setLike(db, "listener", { ...input, liked: false }), {
      liked: false,
      likeCount: 0,
    });
  assert.equal(await view(id, "listener"), 1);
  await updateTune(db, files, "author", { ...fields, id, status: "draft" });
  assert.equal(await view(id, "third"), undefined);
  assert.equal(await view(id, "listener"), undefined);
  assert.equal(Number((await read(id)).play_count), 1);
  assert.equal(await view("absent", "listener"), undefined);
  await assert.rejects(setLike(db, "listener", input), { status: 404 });
  await assert.rejects(addComment(db, me, comment), { status: 404 });
});

test("a failed file deletion hides the tune but keeps the key and can be resumed", async () => {
  const input = await upload();
  const { id } = await finishUpload(db, files, "author", input);
  await assert.rejects(removeTune(db, files, "listener", id), { status: 404 });
  const key = (await storedTune(id)).midi_file_key;
  const broken = Object.create(files) as FileBucket;
  broken.delete = async () => {
    throw new Error("Simulated file failure");
  };
  await assert.rejects(removeTune(db, broken, "author", id), /Simulated file failure/);
  assert.equal(await tuneQuery(db).where("tunes.id", "=", id).executeTakeFirst(), undefined);
  assert.deepEqual(await storedTune(id), { midi_file_key: key, status: "deleting" });
  assert.equal(await view(id, "listener"), undefined);
  assert.ok(await files.get(key));
  await assert.rejects(updateTune(db, files, "author", { id, ...fields }), { status: 404 });
  await assert.rejects(setLike(db, "listener", { tuneId: id, liked: true }), { status: 404 });
  assert.equal(await removeTune(db, files, "author", id), true);
  assert.equal(await removeTune(db, files, "author", id), true);
  assert.equal(await files.get(key), null);
  assert.deepEqual(await files.listVersions(key), []);
  await assert.rejects(finishUpload(db, files, "author", input), { status: 404 });
});

test("a deletion with more than 3,000 related records progresses in bounded transactions", async () => {
  const { id } = await finishUpload(db, files, "author", await upload());
  for (let start = 0; start < 3001; start += 500) {
    await db
      .insertInto("tune_likes")
      .values(
        Array.from({ length: Math.min(500, 3001 - start) }, (_, i) => ({
          tune_id: id,
          user_id: "synthetic-" + (start + i),
        })),
      )
      .execute();
  }
  assert.equal(await removeTune(db, files, "author", id), false);
  assert.ok((await resumeRemoval(() => removeTune(db, files, "author", id))).complete);
  assert.equal(
    await db
      .selectFrom("tune_likes")
      .select("tune_id")
      .where("tune_id", "=", id)
      .executeTakeFirst(),
    undefined,
  );
});

test("account cleanup blocks new writes, removes all works and reconciles other authors' counts", async () => {
  const subject = identity("leaving");
  const old = await signInAccount(db, subject);
  const me = (await lookupAccount(db, subject.userSub, old))!;
  const first = await finishUpload(db, files, "author", await upload());
  const second = await finishUpload(db, files, "listener", await upload("listener"));
  await finishUpload(db, files, me.id, await upload(me.id));
  const interrupted = await upload(me.id);
  for (const { id } of [first, second]) {
    await setLike(db, me.id, { tuneId: id, liked: true });
    await setLike(db, "author", { tuneId: id, liked: true });
    await addComment(db, me, { tuneId: id, body: "test", requestId: id });
  }
  await db
    .insertInto("tune_comments")
    .values(
      Array.from({ length: 401 }, (_, i) => ({
        id: "bulk-" + i,
        tune_id: first.id,
        user_id: me.id,
        body: "test",
      })),
    )
    .execute();
  await db.updateTable("tunes").set({ comment_count: 402 }).where("id", "=", first.id).execute();
  assert.equal(await removeAccount(db, files, me.id), false);
  assert.equal(await lookupAccount(db, subject.userSub, old), null);
  assert.equal(await signInAccount(db, subject), old);
  const stranger = identity("another");
  stranger.claims.email = subject.claims.email;
  await assert.rejects(signInAccount(db, stranger), { status: 409 });
  assert.equal((await lookupAccount(db, subject.userSub, old, true))?.deleting, true);
  assert.equal(await publicProfile(db, files, me.username), null);
  await seedUser("after-removal");
  await assert.rejects(updateProfile(db, files, me.id, { username: "unavailable" }), {
    status: 403,
  });
  await assert.rejects(updateProfile(db, files, "after-removal", { username: me.username }), {
    status: 409,
  });
  await assert.rejects(finishUpload(db, files, me.id, interrupted), { status: 403 });
  await assert.rejects(upload(me.id), { status: 403 });
  await assert.rejects(
    addComment(db, me, { tuneId: first.id, body: "new", requestId: "later1234" }),
    { status: 403 },
  );
  assert.ok((await resumeRemoval(() => removeAccount(db, files, me.id))).complete);
  for (const { id } of [first, second]) {
    const row = await read(id);
    assert.equal(Number(row.comment_count), 0);
    assert.equal(Number(row.like_count), 1);
  }
  assert.equal(await lookupAccount(db, subject.userSub, old, true), null);
  const claimed = await updateProfile(db, files, "after-removal", { username: me.username });
  assert.deepEqual(await publicProfile(db, files, me.username), publicFields(claimed));
  const fresh = await signInAccount(db, subject);
  assert.notEqual(fresh, old);
  assert.equal(await lookupAccount(db, subject.userSub, old), null);
  assert.notEqual((await lookupAccount(db, subject.userSub, fresh))?.id, me.id);
});

test("popular pages use likes, precise publication time and ID even when plays run in reverse", async () => {
  const older = "2020-01-01T01:02:03.000001Z";
  const newer = "2020-01-01T01:02:03.000002Z";
  const rows = [
    { id: "rank_a", like_count: 3, published_at: older },
    { id: "rank_d", like_count: 2, published_at: newer },
    { id: "rank_b", like_count: 2, published_at: newer },
    { id: "rank_z", like_count: 2, published_at: older },
    { id: "rank_y", like_count: 1, published_at: newer },
    { id: "rank_x", like_count: 1, published_at: newer },
    { id: "rank_c", like_count: 0, published_at: newer },
  ];
  await db
    .insertInto("tunes")
    .values(
      rows.map((row, i) => ({
        ...row,
        play_count: i * 10,
        user_id: "author",
        title: "Ranking fixture",
        midi_file_key: `midi/${generateId(18)}.mid`,
      })),
    )
    .execute();
  const query = { sort: "popular" as const, query: "Ranking fixture", limit: 2 };
  const first = await listTunes(db, files, query);
  assert.deepEqual(first.next, { id: "rank_d", likes: 2, at: newer.replace("Z", "+00:00") });
  await assert.rejects(
    listTunes(db, files, { ...query, sort: "latest", cursor: first.next }),
    /Invalid cursor/,
  );
  await assert.rejects(
    listComments(db, "rank_d", undefined, { limit: 2, cursor: first.next }),
    /Invalid cursor/,
  );
  await db.updateTable("tunes").set({ play_count: 100 }).where("id", "=", "rank_b").execute();
  const ids = first.items.map((item) => item.id);
  let result = first;
  for (let page = 2; page <= 4; page++) {
    result = await listTunes(db, files, { ...query, cursor: cursorSchema.parse(result.next) });
    ids.push(...result.items.map((item) => item.id));
  }
  assert.equal(result.next, null);
  assert.deepEqual(
    ids,
    rows.map((row) => row.id),
  );
});

test("browsing reaches all pages, including time ties, with literal search and public-only associations", async () => {
  const userId = "pager";
  await seedUser(userId);
  const rows = Array.from({ length: 103 }, (_, n) => ({
    id: "page_" + String(n).padStart(3, "0"),
    user_id: userId,
    title: n === 1 ? "literal %_\\" : "literal more",
    midi_file_key: `midi/${generateId(18)}.mid`,
    published_at: "2020-01-01T01:02:03.00000" + (n === 1 ? 2 : 1) + "Z",
    status: n === 102 ? "draft" : "published",
    like_count: n % 3,
    play_count: n % 4,
  }));
  await db.insertInto("tunes").values(rows).execute();
  await db
    .insertInto("tune_likes")
    .values(rows.map((row) => ({ user_id: userId, tune_id: row.id })))
    .execute();
  const author = { kind: "author" as const, userId };
  const query = { sort: "latest" as const, limit: 50 };
  const first = await listTunes(db, files, query, author);
  assert.equal(first.total, 102);
  assert.equal(first.items[0].id, rows[1].id);
  assert.ok(first.next);
  assert.ok("at" in first.next && first.next.at.includes(".000001"));
  await db
    .insertInto("tunes")
    .values({ ...rows[0], id: "page_new", published_at: "2021-01-01T00:00:00Z" })
    .execute();
  const second = await listTunes(
    db,
    files,
    { ...query, cursor: cursorSchema.parse(first.next) },
    author,
  );
  assert.ok(second.next);
  const third = await listTunes(db, files, { ...query, cursor: second.next }, author);
  assert.equal(third.next, null);
  assert.deepEqual(
    [...first.items, ...second.items, ...third.items].map((r) => r.id).sort(),
    rows.slice(0, -1).map((r) => r.id),
  );
  assert.equal((await listTunes(db, files, query, { kind: "owned", userId })).total, 104);
  const liked = await listTunes(db, files, query, { kind: "liked", userId });
  assert.equal(liked.total, 102);
  assert.ok(liked.next);
  assert.ok(!liked.items.some((item) => item.status === "draft"));
  const matched = await listTunes(db, files, { ...query, query: "%_\\" });
  assert.deepEqual(
    matched.items.map((row) => row.id),
    [rows[1].id],
  );
  const popular = { ...query, sort: "popular" as const };
  const top = await listTunes(db, files, popular, author);
  const next = await listTunes(
    db,
    files,
    { ...popular, cursor: cursorSchema.parse(top.next) },
    author,
  );
  assert.equal(new Set([...top.items, ...next.items].map((row) => row.id)).size, 100);
  await assert.rejects(
    listTunes(db, files, { ...popular, cursor: first.next }, author),
    /Invalid cursor/,
  );
  await db.insertInto("tags").values({ id: "plus", slug: "page-c++" }).execute();
  await db
    .insertInto("tune_tags")
    .values(
      rows
        .slice(-3)
        .map((r) => ({ tune_id: r.id, tag_id: "plus", display_name: "Page-C++", position: 0 })),
    )
    .execute();
  const tags = ["Page-Ｃ++", "page-c++"];
  assert.equal((await listTunes(db, files, { ...query, tags })).items.length, 2);
  assert.equal((await relatedTunes(db, rows[100].id, { limit: 2 })).items[0].id, rows[101].id);
  assert.deepEqual((await relatedTunes(db, rows[102].id, { limit: 2 })).items, []);

  await db.insertInto("tags").values({ id: "chip", slug: "8bit" }).execute();
  await db
    .insertInto("tune_tags")
    .values(
      [99, 100, 102].map((n) => ({
        tune_id: rows[n].id,
        tag_id: "chip",
        display_name: "8bit",
        position: 1,
      })),
    )
    .execute();
  const both = { ...popular, tags: [...tags, "８bit"] };
  const filtered = await listTunes(db, files, { ...both, query: "literal" });
  assert.deepEqual(
    filtered.items.map((item) => item.id),
    [rows[100].id],
  );
  assert.deepEqual((await listTunes(db, files, { ...both, query: "%_" })).items, []);
  const missing = Array.from({ length: 9 }, (_, i) => "missing" + i);
  assert.deepEqual(
    (await listTunes(db, files, { ...both, tags: [...tags, ...missing] })).items,
    [],
  );
  await db
    .insertInto("tune_tags")
    .values({ tune_id: rows[101].id, tag_id: "chip", display_name: "8bit", position: 1 })
    .execute();
  const page = await listTunes(db, files, { ...both, limit: 1 });
  assert.ok(page.next);
  const rest = await listTunes(db, files, { ...both, cursor: page.next });
  assert.deepEqual(
    [...page.items, ...rest.items].map((item) => item.id),
    [rows[101].id, rows[100].id],
  );
});

test("comment cursors survive deletion of the boundary and keep private discussions private", async () => {
  const { id } = await finishUpload(db, files, "author", await upload());
  const rows = Array.from({ length: 51 }, (_, n) => ({
    id: "reply_" + String(n).padStart(3, "0"),
    user_id: "author",
    tune_id: id,
    body: "test",
  }));
  await db.insertInto("tune_comments").values(rows).execute();
  const first = await listComments(db, id, undefined, { limit: 50 });
  assert.equal(first.total, 51);
  assert.ok(first.next);
  await deleteComment(db, "author", first.next.id);
  const second = await listComments(db, id, undefined, {
    limit: 50,
    cursor: cursorSchema.parse(first.next),
  });
  assert.equal(second.total, 50);
  assert.deepEqual(
    second.items.map((r) => r.id),
    [rows[50].id],
  );
  await updateTune(db, files, "author", { ...fields, id, status: "draft" });
  assert.equal((await listComments(db, id, undefined, { limit: 50 })).total, 0);
  assert.deepEqual((await relatedTunes(db, id, { limit: 6 })).items, []);
  assert.equal((await listComments(db, id, "listener", { limit: 50 })).total, 0);
  assert.equal((await listComments(db, id, "author", { limit: 50 })).total, 50);
});

test("publishing a draft keeps its creation time private across public projections", async () => {
  const title = "Private creation time";
  const { id } = await finishUpload(db, files, "author", {
    ...(await upload()),
    title,
    status: "draft",
  });
  const created = new Date("2020-01-01T00:00:00Z");
  await db.updateTable("tunes").set({ created_at: created }).where("id", "=", id).execute();
  const query = { sort: "latest", limit: 1, query: title } as const;
  const owner = { kind: "owned", userId: "author" } as const;
  assert.equal((await openTune(db, files, id, "author"))?.tune.createdAt, created.toISOString());
  const updated = await updateTune(db, files, "author", { id, status: "published" });
  assert.equal(updated.createdAt, created.toISOString());
  assert.ok(updated.publishedAt);
  assert.notEqual(updated.publishedAt, updated.createdAt);
  assert.equal((await listTunes(db, files, query, owner)).items[0].createdAt, updated.createdAt);
  for (const tune of [
    (await listTunes(db, files, query)).items[0],
    (await listTunes(db, files, query, { kind: "author", userId: "author" })).items[0],
    (await describeTune(db, files, id, "author"))?.tune,
    (await openTune(db, files, id))?.tune,
    (await openTune(db, files, id, "listener"))?.tune,
  ]) {
    assert.equal(tune?.id, id);
    assert.equal(tune?.publishedAt, updated.publishedAt);
    assert.ok(!("createdAt" in tune!));
    assert.ok(!JSON.stringify(tune).includes(created.toISOString()));
  }
});

test("page metadata and signed MIDI access reflect visibility on each request", async () => {
  const { id } = await finishUpload(db, files, "author", await upload());
  const meta = await describeTune(db, files, id);
  assert.equal(meta?.tune?.id, id);
  assert.ok(!("midiFileHandle" in meta!));
  assert.ok(await downloadTune(db, files, id));
  await updateTune(db, files, "author", { ...fields, id, status: "draft" });
  for (const viewer of [undefined, "listener"]) {
    assert.equal(await describeTune(db, files, id, viewer), null);
    assert.equal(await openTune(db, files, id, viewer), null);
    assert.equal(await downloadTune(db, files, id, viewer), null);
  }
  assert.deepEqual(await describeTune(db, files, id, "author"), { tune: null });
  assert.equal((await openTune(db, files, id, "author"))?.isOwner, true);
  assert.ok(await downloadTune(db, files, id, "author"));
  await removeTune(db, files, "author", id);
  assert.equal(await downloadTune(db, files, id, "author"), null);
});

test("related works rank tags, then shared words, then newest, and page without gaps", async () => {
  const userId = "relator";
  await seedUser(userId);
  const row = (id: string, title: string, extra: object = {}) => ({
    id: "rel_" + id,
    user_id: userId,
    title,
    midi_file_key: `midi/${generateId(18)}.mid`,
    status: "published",
    published_at: "2019-01-01T00:00:00.000001Z",
    ...extra,
  });
  const rows = [
    row("current", "Zebra quartz 迷宮", { description: "ゲーム" }),
    row("tag_low", "plain", { like_count: 1 }),
    row("tag_high", "plain", { like_count: 5 }),
    row("word_two", "quartz", { description: "two zebras" }),
    row("word_ja", "plain", { description: "秘密の迷宮だ" }),
    row("substring", "zebrawood quartzite", { published_at: "2018-01-01T00:00:00Z" }),
    row("draft", "Zebra quartz 迷宮", { status: "draft" }),
    ...Array.from({ length: 25 }, (_, i) =>
      row("word_" + String(i).padStart(2, "0"), "ZEBRA", { like_count: 100 }),
    ),
  ];
  // 他のテストが直接追加した公開行にも、実際の公開処理と同じく公開日時を持たせる。
  await db
    .updateTable("tunes")
    .set({ published_at: "2000-01-01T00:00:00Z" })
    .where("status", "=", "published")
    .where("published_at", "is", null)
    .execute();
  await db.insertInto("tunes").values(rows).execute();
  await db.insertInto("tags").values({ id: "rel", slug: "related-test" }).execute();
  await db
    .insertInto("tune_tags")
    .values(
      ["current", "tag_low", "tag_high", "draft"].map((id) => ({
        tune_id: "rel_" + id,
        tag_id: "rel",
        display_name: "related-test",
        position: 0,
      })),
    )
    .execute();

  const walk = async (limit: number) => {
    const ids: string[] = [];
    let cursor;
    do {
      const page = await relatedTunes(db, "rel_current", { cursor, limit });
      assert.ok(page.items.length <= limit);
      assert.ok(page.items.every((item) => item.status === "published" && !("createdAt" in item)));
      ids.push(...page.items.map((item) => item.id));
      cursor = page.next ? relatedCursorSchema.parse(page.next) : undefined;
    } while (cursor);
    return ids;
  };
  const all = await walk(10_000);
  const published = await db
    .selectFrom("tunes")
    .innerJoin("users", "users.id", "tunes.user_id")
    .select("tunes.id")
    .where("tunes.status", "=", "published")
    .where("users.deleting_at", "is", null)
    .where("tunes.id", "!=", "rel_current")
    .execute();
  assert.deepEqual([...all].sort(), published.map((tune) => tune.id).sort());
  assert.deepEqual(all.slice(0, 5), [
    "rel_tag_high",
    "rel_tag_low",
    "rel_word_two",
    "rel_word_ja",
    "rel_word_24",
  ]);
  assert.equal(all[28], "rel_word_00");
  assert.ok(all.indexOf("rel_substring") > 28);
  for (const limit of [1, 6, 12]) assert.deepEqual(await walk(limit), all);

  const first = await relatedTunes(db, "rel_current", { limit: 6 });
  await db.updateTable("tunes").set({ status: "draft" }).where("id", "=", "rel_current").execute();
  const hidden = await relatedTunes(db, "rel_current", {
    cursor: relatedCursorSchema.parse(first.next),
    limit: 12,
  });
  assert.deepEqual(hidden, { items: [], next: null, total: null });
});
