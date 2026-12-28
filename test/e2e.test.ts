import { test } from "node:test";
import assert from "node:assert";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { ApiNamespaceClient } from "aws-cdk-blocks/client";
import type { tunes as tunesType, users as usersType } from "../cdk-blocks/index.js";

// npm is npm.cmd on Windows, which spawn won't resolve without a shell.
const isWin = process.platform === "win32";

const serverPort: number =
  JSON.parse(readFileSync("package.json", "utf-8")).blocks?.dev?.port ?? 3000;
const baseUrl = process.env.TEST_URL || `http://localhost:${serverPort}`;
let server: ChildProcess | null = null;

async function isServerReady() {
  try {
    const res = await fetch(baseUrl);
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
  console.log(`Testing ${baseUrl}...`);

  if (!process.env.TEST_URL && !(await isServerReady())) {
    server = spawn("npm", ["run", "dev:server"], {
      cwd: process.cwd(),
      stdio: ["ignore", "pipe", "pipe"],
      detached: !isWin,
      shell: isWin,
      env: { ...process.env, NODE_OPTIONS: "" },
    });
    server.unref();
  }

  await waitForServer();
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

async function getApiUrl(): Promise<string> {
  const configUrl = `${baseUrl.replace(/\/$/, "")}/.blocks-sandbox/config.json`;
  const response = await fetch(configUrl);
  assert.ok(response.ok, `expected ${configUrl} to respond ok`);
  const config = await response.json();
  assert.strictEqual(
    typeof config.apiUrl,
    "string",
    "AWS CDK Blocks config should contain an API URL",
  );
  return new URL(config.apiUrl, baseUrl).href;
}

test("home page loads", async () => {
  const res = await fetch(baseUrl);
  assert.strictEqual(res.status, 200, "Home page should return 200");
});

test("app: server serves its AWS CDK Blocks config", async () => {
  await getApiUrl();
});

test("tunes.list returns public list and users.me returns null when signed out", async () => {
  const apiUrl = await getApiUrl();
  const tunes = ApiNamespaceClient<typeof tunesType>("tunes", { url: apiUrl });
  const users = ApiNamespaceClient<typeof usersType>("users", { url: apiUrl });

  const listResult = await tunes.list({ limit: 10 });
  assert.ok(Array.isArray(listResult.items));
  assert.ok(listResult.next === null || typeof listResult.next.id === "string");
  assert.strictEqual(listResult.total, null);

  const me = await users.me();
  assert.strictEqual(me, null);
});

test("tunes.requestUpload rejects unauthenticated callers with 401", async () => {
  const apiUrl = await getApiUrl();
  const tunes = ApiNamespaceClient<typeof tunesType>("tunes", { url: apiUrl });

  await assert.rejects(
    () => tunes.requestUpload({ accountId: "synthetic", fileSize: 256, contentType: "audio/midi" }),
    (err: unknown) => {
      return typeof err === "object" && err !== null && "status" in err && err.status === 401;
    },
  );
});

test("anonymous detail pages consistently reject missing and invalid ids without requiring cookies", async () => {
  const id = "missing-" + crypto.randomUUID();
  const tunes = ApiNamespaceClient<typeof tunesType>("tunes", { url: await getApiUrl() });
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
  const url = await getApiUrl();
  const tunes = ApiNamespaceClient<typeof tunesType>("tunes", { url });
  const users = ApiNamespaceClient<typeof usersType>("users", { url });
  for (const call of [
    () => users.listMyTunes("test"),
    () => users.listMyLikes("test"),
    () => tunes.open("test", "test"),
    () => tunes.canPlay("test", "test"),
    () => tunes.download("test", "test"),
    () => tunes.listComments("test", "test"),
  ])
    await assert.rejects(
      call,
      (err: unknown) =>
        typeof err === "object" && err !== null && "status" in err && err.status === 401,
    );
});
