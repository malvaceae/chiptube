import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { ImageResponse } from "next/og";
import { cardFont } from "../app/og/font";
import { GET as common } from "../app/og/route";

async function png(response: Response) {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(response.headers.get("location"), null);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.toString("hex", 0, 8), "89504e470d0a1a0a");
  assert.equal(bytes.readUInt32BE(16), 1200);
  assert.equal(bytes.readUInt32BE(20), 630);
  assert.equal(bytes.toString("ascii", bytes.length - 8, bytes.length - 4), "IEND");
  return bytes;
}

test("social cards only draw public metadata, with no tracking or remote assets", async (t) => {
  const api = registerHooks({
    resolve(name, context, next) {
      if (name === "cdk-blocks")
        return { url: "data:text/javascript,export const tunes={}", shortCircuit: true };
      return next(name, context);
    },
  });
  t.after(() => api.deregister());
  const { tunes } = await import("cdk-blocks");
  const { GET } = await import("../app/og/watch/route");
  const originalFetch = globalThis.fetch;
  const remote = t.mock.fn(() => {
    throw new Error("Unexpected network request");
  });
  t.mock.method(globalThis, "fetch", (url: string, init?: RequestInit) =>
    String(url).startsWith("data:") ? originalFetch(url, init) : remote(),
  );
  const tune = {
    id: "AbC_-1",
    title: "月の光 <&> 🎹 👩‍🚀 㐀",
    author: { displayName: "Someone & Friends" },
    bpm: 120,
    durationMs: 189000,
    status: "published",
  };
  let result: { tune: typeof tune | null } | null = { tune };
  const get = t.mock.fn(async (_id: string) => result);
  const open = t.mock.fn();
  Object.assign(tunes, { get, open });
  function watch(query: string) {
    return GET(
      new Request("https://preview.example.test/og/watch?" + query, {
        headers: { cookie: "session=owner" },
      }),
    );
  }
  const fallback = await png(await common());
  for (const query of ["", "v=", "v=a&v=a", "v=%20AbC", "v=A%2FB", "v=" + "a".repeat(65)]) {
    assert.deepEqual(await png(await watch(query)), fallback);
  }
  assert.equal(get.mock.callCount(), 0);
  const query = "v=AbC_-1";
  const first = await png(await watch(query));
  assert.deepEqual(get.mock.calls[0].arguments, [tune.id]);
  assert.notDeepEqual(first, fallback);
  result = { tune: { ...tune, title: "月の光 <&> ♪ ♪ ♪" } };
  assert.deepEqual(await png(await watch(query)), first);
  assert.deepEqual(await png(await watch("v=abc_-1")), fallback);
  const glyphs = "ﾊﾞﾝﾄﾞ 𠮷野家 𩸽 か゚ ™ © ® ♥ ♠ ♯ ♭ ♮ ♩ ♪ ♫ ♬ ★";
  const { text } = await cardFont();
  assert.equal(text(glyphs).value, glyphs);
  assert.equal(text("葛󠄀城 ♥︎ ♥️ A\u200bB").value, "葛城 ♥ ♥ AB");
  assert.equal(text("🎹 👩‍🚀 🇯🇵 1️⃣").value, "♪ ♪ ♪ ♪");
  result = { tune: { ...tune, title: glyphs, author: { displayName: "葛󠄀城 ♥️" } } };
  const supported = await png(await watch(query));
  assert.notDeepEqual(supported, fallback);
  result = { tune: { ...tune, title: glyphs, author: { displayName: "葛城 ♥" } } };
  assert.deepEqual(await png(await watch(query)), supported);
  for (const title of ["봄의 노래", "A🎹🎹", "\u200b"]) {
    result = { tune: { ...tune, title } };
    assert.deepEqual(await png(await watch(query)), fallback);
  }
  result = { tune: { ...tune, title: "音乐", author: { displayName: "A김" } } };
  const mixed = await png(await watch(query));
  assert.notDeepEqual(mixed, fallback);
  result = { tune: { ...tune, title: "音♪", author: { displayName: "" } } };
  assert.deepEqual(await png(await watch(query)), mixed);
  for (const title of ["夜の音楽会".repeat(20), "W".repeat(100)]) {
    result = { tune: { ...tune, title, author: { displayName: title.slice(0, 60) } } };
    const image = await png(await watch(query));
    assert.notDeepEqual(image, first);
    assert.notDeepEqual(image, fallback);
  }
  for (result of [{ tune: { ...tune, status: "draft" } }, { tune: null }, null]) {
    assert.deepEqual(await png(await watch(query)), fallback);
  }
  result = { tune };
  const warn = t.mock.method(console, "warn", () => {});
  get.mock.mockImplementationOnce(async () => {
    throw new Error("Private lookup error");
  });
  assert.deepEqual(await png(await watch(query)), fallback);
  let rejectLate!: (error: Error) => void;
  get.mock.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        rejectLate = reject;
      }),
  );
  const start = performance.now();
  assert.deepEqual(await png(await watch(query)), fallback);
  assert.ok(performance.now() - start < 3000);
  rejectLate(new Error("Late lookup error"));
  const read = t.mock.method(ImageResponse.prototype, "arrayBuffer");
  read.mock.mockImplementationOnce(() =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new Error("Private stream error"));
        },
      }),
    ).arrayBuffer(),
  );
  assert.deepEqual(await png(await watch(query)), fallback);
  assert.equal(warn.mock.callCount(), 3);
  assert.equal(open.mock.callCount(), 0);
  assert.equal(remote.mock.callCount(), 0);
});

test("common renderer failure has no image, redirect, or diagnostic body", async (t) => {
  t.mock.method(Date, "now", () => Number.MAX_SAFE_INTEGER);
  t.mock.method(console, "error", () => {});
  t.mock.method(ImageResponse.prototype, "arrayBuffer", async () => {
    throw new Error("render failed");
  });
  const response = await common();
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.get("location"), null);
  assert.equal(await response.text(), "");
});
