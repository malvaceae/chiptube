import assert from "node:assert/strict";
import { test } from "node:test";
import { publish, UnknownPublication } from "./publication";
import { publishFields, splitTags } from "./validation/schemas";

const file = new Blob([new ArrayBuffer(25)]);
const fields = { title: "Test", tags: [], description: "", status: "draft" as const };

function scenario() {
  const events: string[] = [];
  const controller = new AbortController();
  const api = {
    async requestUpload() {
      events.push("request");
      return {
        uploadId: "upload01",
        uploadHandle: { getUrl: () => "https://example.invalid/upload" },
      };
    },
    async create() {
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

test("invalid tags are rejected before upload, including a ninth tag", () => {
  const tags = splitTags("AA, BB、CC ,,DD ,EE, FF, GG,HH, II");
  assert.equal(tags.length, 9);
  assert.equal(publishFields.safeParse({ ...fields, tags }).success, false);
  assert.equal(publishFields.safeParse({ ...fields, tags: tags.slice(0, 8) }).success, true);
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
