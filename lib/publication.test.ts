import assert from "node:assert/strict";
import { test } from "node:test";
import { hasUploadEdits, publish, UnknownPublication } from "./publication";
import { addTags, tagListPlacement } from "./tune-tags";
import { limitTitle, publishFields, splitTags } from "./validation/schemas";

const file = new Blob([new ArrayBuffer(25)]);
const fields = { title: "Test", tags: [], description: "", status: "draft" as const };

test("the suggested Studio title alone does not require confirmation when closing", () => {
  assert.equal(hasUploadEdits("Test", fields, ""), false);
  assert.equal(hasUploadEdits("Test", { ...fields, title: "" }, ""), true);
  assert.equal(hasUploadEdits("Test", { ...fields, description: "Note" }, ""), true);
  assert.equal(hasUploadEdits("Test", { ...fields, tags: ["Chip"] }, ""), true);
  assert.equal(hasUploadEdits("Test", fields, "unfinished"), true);
  assert.equal(hasUploadEdits("Test", { ...fields, status: "published" }, ""), true);
});

function scenario() {
  const events: string[] = [];
  const controller = new AbortController();
  const api = {
    async requestUpload(accountId: string, input: { fileSize: number }) {
      assert.equal(accountId, "owner");
      assert.deepEqual(input, { fileSize: file.size });
      events.push("request");
      return {
        uploadId: "upload01",
        uploadHandle: { getUrl: () => "https://example.invalid/upload" },
      };
    },
    async create(accountId: string, input: object) {
      assert.equal(accountId, "owner");
      assert.deepEqual(input, { ...fields, uploadId: "upload01" });
      events.push("create");
      return { id: "tune01" };
    },
    async cancelUpload(): Promise<{ id: string | null }> {
      events.push("cancel");
      return { id: null };
    },
  };
  const send = () =>
    publish(api, "owner", file, fields, controller.signal, (uploadId) => {
      assert.equal(uploadId, "upload01");
      events.push("commit");
    });
  return { controller, api, events, send };
}

test("suggested titles never split an emoji or combining sequence", () => {
  const prefix = "a".repeat(99);
  for (const name of [prefix + "🎹", prefix + "e\u0301", prefix + "🏳️‍🌈"])
    assert.equal(limitTitle(name), prefix);
  assert.equal(limitTitle(prefix + "b"), prefix + "b");
});
test("a blank title is a title error and a malformed description is not", () => {
  for (const title of ["", " \u3000 "]) {
    const result = publishFields.safeParse({ ...fields, title });
    assert.deepEqual(result.error?.issues[0].path, ["title"]);
  }
  const result = publishFields.safeParse({ ...fields, description: "bad\0text" });
  assert.deepEqual(result.error?.issues[0].path, ["description"]);
});
test("tag suggestions leave the submit button clear, including after scrolling", () => {
  assert.deepEqual(tagListPlacement(390, 230, 170), { up: true, height: 195 });
  assert.deepEqual(tagListPlacement(4, 230, 170), { up: false, height: 160 });
  assert.deepEqual(tagListPlacement(310, 220, 188), { up: false, height: 178 });
  assert.deepEqual(tagListPlacement(50, 164, 170), { up: false, height: 154 });
});
test("adding tags uses normalized slugs, preserves sharps, and rejects the entire invalid paste", () => {
  const original = ["Ｃ＃", "Rock"];
  assert.deepEqual(addTags([], ["#key"]), { tags: ["#key"] });
  assert.deepEqual(addTags(original, "#C#, rock、＃Pop, テスト"), {
    tags: [...original, "Pop", "テスト"],
  });
  assert.deepEqual(addTags(original, "a, b, c, d, e, f, g"), { error: "tagLimit" });
  assert.deepEqual(addTags(original, "a, " + "b".repeat(33)), { error: "tagTooLong" });
  assert.deepEqual(original, ["Ｃ＃", "Rock"]);
});
test("invalid tags are rejected before upload, including a ninth tag", () => {
  const tags = splitTags("AA, BB、CC ,,DD ,EE, FF, GG,HH, II");
  assert.equal(tags.length, 9);
  assert.equal(publishFields.safeParse({ ...fields, tags }).success, false);
  assert.equal(publishFields.safeParse({ ...fields, tags: tags.slice(0, 8) }).success, true);
});

test("publication uses the original account and explicit visibility", async (ctx) => {
  ctx.mock.method(globalThis, "fetch", async () => new Response());
  assert.equal(await scenario().send(), "tune01");
});

test("a late upload response after cancel cannot start a PUT or publish", async (ctx) => {
  const { controller, events, send } = scenario();
  const put = ctx.mock.method(globalThis, "fetch", async () => new Response());
  const result = send();
  controller.abort();
  await assert.rejects(result, { name: "AbortError" });
  assert.equal(put.mock.callCount(), 0);
  assert.deepEqual(events, ["request", "cancel"]);
});

test("a PUT which completes after cancellation cannot publish", async (ctx) => {
  const { controller, events, send } = scenario();
  ctx.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    assert.equal(options.signal, controller.signal);
    assert.equal(options.method, "PUT");
    assert.equal(new Headers(options.headers).get("Content-Type"), "audio/midi");
    controller.abort();
    return new Response();
  });
  await assert.rejects(send(), { name: "AbortError" });
  assert.deepEqual(events, ["request", "cancel"]);
});

test("a lost response is reconciled with the original reservation", async (ctx) => {
  ctx.mock.method(globalThis, "fetch", async () => new Response());
  const { api, events, send } = scenario();
  api.create = async () => {
    events.push("create");
    throw new Error("lost");
  };
  api.cancelUpload = async () => {
    events.push("check");
    return { id: "saved" };
  };
  assert.equal(await send(), "saved");
  assert.deepEqual(events, ["request", "commit", "create", "check"]);
  api.cancelUpload = async () => {
    throw new Error("offline");
  };
  await assert.rejects(
    send(),
    (error) => error instanceof UnknownPublication && error.uploadId === "upload01",
  );
});
