import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { ApiNamespaceClient } from "aws-cdk-blocks/client";
import type { tunes as tunesType, users as usersType } from "../cdk-blocks/index.js";
import { createDefaultStudioProject } from "../lib/studio/project";

const isWin = process.platform === "win32";

const serverPort: number =
  JSON.parse(readFileSync("package.json", "utf-8")).blocks?.dev?.port ?? 3000;
const baseUrl = process.env.TEST_URL || `http://localhost:${serverPort}`;
let server: ChildProcess | null = null;
let api: Awaited<ReturnType<typeof connectApi>>;

async function isServerReady() {
  try {
    const res = await fetch(baseUrl);
    await res.body?.cancel();
    return res.status === 200;
  } catch {
    return false;
  }
}

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    if (await isServerReady()) return;
    await sleep(1000);
  }
  throw new Error(`Next.js dev server did not become ready at ${baseUrl}`);
}

test.before(async () => {
  const ready = await isServerReady();
  if (!process.env.TEST_URL && !ready) {
    // Windowsではnpm.cmdの起動にシェルが必要なため、引数を含む固定コマンドを渡す。
    server = spawn("npm run dev", {
      stdio: "ignore",
      detached: !isWin,
      shell: true,
      env: { ...process.env, NODE_OPTIONS: "" },
    });
    server.unref();
  }

  if (!ready) await waitForServer();
  api = await connectApi();
});

function signalServer(pid: number, signal: NodeJS.Signals | 0) {
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}

async function waitForServerExit(pid: number, ms: number) {
  for (const deadline = Date.now() + ms; signalServer(pid, 0); await sleep(100)) {
    if (Date.now() >= deadline) return false;
  }
  return true;
}

test.after(async () => {
  if (!server?.pid) return;
  if (isWin) {
    spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }
  if (!signalServer(server.pid, "SIGTERM") || (await waitForServerExit(server.pid, 15_000))) return;
  signalServer(server.pid, "SIGKILL");
  await waitForServerExit(server.pid, 2_000);
});

async function connectApi() {
  const configUrl = `${baseUrl.replace(/\/$/, "")}/.blocks-sandbox/config.json`;
  const response = await fetch(configUrl);
  assert.ok(response.ok, `expected ${configUrl} to respond ok`);
  const config = await response.json();
  assert.ok(
    typeof config.apiUrl === "string" && config.apiUrl.trim(),
    "missing CDK Blocks API URL",
  );
  const url = new URL(config.apiUrl, baseUrl).href;
  return {
    tunes: ApiNamespaceClient<typeof tunesType>("tunes", { url }),
    users: ApiNamespaceClient<typeof usersType>("users", { url }),
  };
}

test("home page renders the feed sort controls", async () => {
  const res = await fetch(baseUrl);
  assert.equal(res.status, 200);
  assert.ok(
    /<fieldset\b[^>]*aria-label="Sort order"/.test(await res.text()),
    "missing feed sort controls",
  );
});

test("direct navigation to Studio, upload and settings works alongside the upload overlay", async () => {
  for (const path of ["/studio", "/upload", "/settings?tab=tunes"]) {
    const response = await fetch(new URL(path, baseUrl));
    assert.equal(response.status, 200, path);
    if (path === "/studio") {
      const html = await response.text();
      const frame = html.match(/<header class="workTop line">[\s\S]*?<\/main>/)?.[0];
      assert.ok(frame);

      const initial = createDefaultStudioProject();
      assert.ok(frame.includes(`<b class="bone">${initial.title}</b>`));
      assert.ok(frame.includes(`<strong>${initial.tracks[0].name}</strong>`));
      assert.match(frame, /class="roll"/);
      assert.match(
        frame,
        /class="tools line" aria-hidden="true" inert=""[^>]*><div class="line pack">/,
      );
      assert.match(frame, /class="metrics"/);
      assert.match(frame, /class="keys"/);
      assert.doesNotMatch(frame, /<main[^>]*>[\s\S]*?<svg/);
      assert.match(frame, /aria-busy="true"/);
      assert.match(frame, /<output><\/output>/);
      assert.doesNotMatch(
        frame,
        /class="saved success|<button\b|<input\b|id="(?:stamp|bpm|measure|beat|bars)"/,
      );
    } else {
      await response.body?.cancel();
    }
  }
});

test("tunes.list returns public list and users.me returns null when signed out", async () => {
  const listResult = await api.tunes.list({ limit: 10 });
  assert.ok(Array.isArray(listResult.items));
  assert.ok(listResult.next === null || typeof listResult.next.id === "string");
  assert.equal(listResult.total, null);
  assert.equal(await api.users.me(), null);
});

test("unknown routes render the site navigation and a way home in the 404 response", async () => {
  const response = await fetch(new URL("/missing-" + crypto.randomUUID(), baseUrl));
  assert.equal(response.status, 404);
  const html = await response.text();
  assert.match(html, /<meta name="robots" content="noindex"/);
  const header = html.match(/<header\b[^>]*>[\s\S]*?<\/header>/)?.[0];
  assert.ok(header);
  assert.match(header, /<form\b[^>]*role="search"/);
  assert.match(html, /<main\b[^>]*>[\s\S]*?<a\b[^>]*href="\/"/);
});

test("anonymous detail pages consistently reject missing and invalid ids without requiring cookies", async () => {
  const id = "missing-" + crypto.randomUUID();
  const { tunes } = api;
  assert.equal(await tunes.get(id), null);
  assert.equal(await tunes.open(id, null), null);
  assert.equal(await tunes.canPlay(id, null), false);
  assert.equal(await tunes.download(id, null), null);
  for (const path of ["/tunes/" + id, "/tunes/%3Cbad%3E", "/users/%3Cbad%3E"]) {
    const response = await fetch(new URL(path, baseUrl));
    assert.equal(response.status, 404);
    await response.body?.cancel();
  }
  const search = await fetch(new URL("/?q=" + "x".repeat(101), baseUrl));
  assert.equal(search.status, 200);
  await search.body?.cancel();
});

test("a supplied account id never replaces authentication", async () => {
  const { tunes, users } = api;
  for (const call of [
    () => tunes.requestUpload("synthetic", { fileSize: 256 }),
    () => tunes.create("test", { uploadId: "upload01", title: "Example", status: "draft" }),
    () => tunes.update("test", { id: "example", status: "published" }),
    () => tunes.remove("test", "example"),
    () => tunes.cancelUpload("test", "upload01"),
    () => tunes.isLiked("test", "example"),
    () => tunes.setLike("test", { tuneId: "example", liked: true }),
    () => users.listMyTunes("test"),
    () => users.listMyLikes("test"),
    () => tunes.open("test", "test"),
    () => tunes.canPlay("test", "test"),
    () => tunes.download("test", "test"),
    () => tunes.listComments("test", "test"),
  ])
    await assert.rejects(call, { status: 401 });
});
