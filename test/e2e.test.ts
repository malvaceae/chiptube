import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { ApiNamespaceClient } from "aws-cdk-blocks/client";
import { withAuth } from "aws-cdk-blocks/server";
import type { tunes as tunesType, users as usersType } from "../cdk-blocks/index.js";
import { encodeSmf } from "../lib/midi";
import { createDefaultStudioProject } from "../lib/studio/project";
import { MIDI_CONTENT_TYPE } from "../lib/validation/schemas";
import { CdpBrowser, type CdpPage } from "./cdp";

const isWin = process.platform === "win32";

const serverPort: number =
  JSON.parse(readFileSync("package.json", "utf-8")).blocks?.dev?.port ?? 3000;
const baseUrl = process.env.TEST_URL || `http://localhost:${serverPort}`;
let server: ChildProcess | null = null;
let api: Awaited<ReturnType<typeof connectApi>>;
let browserSession: BrowserSession | null = null;

interface BrowserSession {
  browser: CdpBrowser;
  page: CdpPage;
  accountId: string;
  cookieHeader: string;
  tuneId: string;
}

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
  if (browserSession) {
    const { browser, page, accountId, cookieHeader, tuneId } = browserSession;
    browserSession = null;
    try {
      await withAuth(() => api.tunes.remove(accountId, tuneId), cookieHeader);
    } finally {
      await page.close();
      await browser.close();
    }
  }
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
    url,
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

async function ensureBrowserSession(): Promise<BrowserSession> {
  if (browserSession) return browserSession;
  const origin = new URL(baseUrl).origin;
  const browser = await CdpBrowser.launch();
  const page = await browser.openPage(1280, 800);
  try {
    await browser.grantPermissions(origin, ["clipboardReadWrite", "clipboardSanitizedWrite"]);
    await page.goto(new URL("/", baseUrl).href);
    await page.waitFor(`Boolean(document.querySelector(".user"))`, "account menu button");
    await page.eval(`document.querySelector(".user").click()`);
    await page.waitFor(
      `Boolean([...document.querySelectorAll('#accountPanel .menu button')].find((b) => /sign in|ログイン/i.test(b.textContent ?? "")))`,
      "sign in button in account menu",
    );
    await page.eval(
      `(() => {
        const rows = [...document.querySelectorAll('#accountPanel .menu button')];
        const target = rows.find((b) => /sign in|ログイン/i.test(b.textContent ?? ""));
        target.click();
      })()`,
    );

    await page.waitFor(
      `Boolean(document.querySelector('input[type="radio"][value="demo-composer"]'))`,
      "stubIdp account picker",
    );
    await page.eval(
      `(() => {
        const radio = document.querySelector('input[type="radio"][value="demo-composer"]');
        radio.checked = true;
        document.querySelector('form button[type="submit"]').click();
      })()`,
    );
    await page.waitFor(
      `location.origin === ${JSON.stringify(origin)} && location.pathname === "/" && document.readyState === "complete"`,
      "return from stubIdp",
    );

    const cookies = await page.getCookies([baseUrl, api.url]);
    const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    assert.ok(cookieHeader.length > 0, "expected session cookies after sign-in");

    const me = await withAuth(() => api.users.me(), cookieHeader);
    assert.ok(me && !me.deleting, "expected signed-in Demo Composer account");

    const midi = encodeSmf({
      format: 0,
      division: 480,
      tracks: [
        {
          events: [
            { type: "noteOn", tick: 0, channel: 0, pitch: 60, velocity: 100 },
            { type: "noteOff", tick: 1920, channel: 0, pitch: 60, velocity: 0 },
          ],
          endTick: 1920,
        },
      ],
    });
    const upload = await withAuth(
      () => api.tunes.requestUpload(me.id, { fileSize: midi.length }),
      cookieHeader,
    );
    const putUrl =
      typeof upload.uploadHandle?.getUrl === "function"
        ? upload.uploadHandle.getUrl()
        : (upload.uploadHandle as unknown as { url?: string })?.url;
    assert.ok(typeof putUrl === "string" && putUrl.length > 0, "missing upload URL");
    const put = await fetch(putUrl, {
      method: "PUT",
      headers: { "Content-Type": MIDI_CONTENT_TYPE },
      body: Buffer.from(midi),
    });
    assert.ok(put.ok, `synthetic MIDI PUT failed with ${put.status}`);
    const created = await withAuth(
      () =>
        api.tunes.create(me.id, {
          uploadId: upload.uploadId,
          title: "E2E Regression Tune",
          description: "Synthetic tune for regression tests.",
          tags: ["e2e-alpha"],
          status: "published",
        }),
      cookieHeader,
    );
    browserSession = { browser, page, accountId: me.id, cookieHeader, tuneId: created.id };
    return browserSession;
  } catch (error) {
    await page.close();
    await browser.close();
    throw error;
  }
}

async function openTunePage(page: CdpPage, tuneId: string) {
  await page.setTouchEmulation(false);
  await page.setViewport(1280, 800);
  await page.goto(new URL(`/tunes/${encodeURIComponent(tuneId)}`, baseUrl).href);
  await page.waitFor(
    `Boolean(document.querySelector("main#body h1") && document.querySelector(".viewer") && document.querySelector(".ownerActions .minor") && document.querySelector(".frameBtn"))`,
    "owner tune page controls",
  );
  await page.eval(
    `(() => {
      window.__toggleLog = [];
      if (!window.__toggleBound) {
        window.__toggleBound = true;
        document.addEventListener(
          "beforetoggle",
          (event) => {
            const el = event.target;
            const name = el?.querySelector?.("h2")?.textContent || el?.id || el?.tagName;
            window.__toggleLog.push([event.newState, name]);
          },
          true,
        );
      }
    })()`,
  );
  await page.raf(2);
}

async function resetToggleLog(page: CdpPage) {
  await page.eval(`window.__toggleLog = [];`);
}

async function readToggleLog(page: CdpPage): Promise<Array<[string, string]>> {
  return page.eval<Array<[string, string]>>(`window.__toggleLog`);
}

async function closeEditDialogIfOpen(page: CdpPage) {
  const open = await page.eval<boolean>(`Boolean(document.querySelector("dialog[open]"))`);
  if (!open) return;
  await page.eval(
    `(() => {
      const dialog = document.querySelector("dialog[open]");
      dialog?.querySelector(".dialogHead .ib")?.click();
    })()`,
  );
  await page.raf(2);
  const nestedDiscard = await page.eval<boolean>(
    `Boolean(document.querySelector("dialog[open] dialog[open] .danger"))`,
  );
  if (nestedDiscard) {
    await page.eval(`document.querySelector("dialog[open] dialog[open] .danger").click()`);
  }
  await page.waitFor(`!document.querySelector("dialog[open]")`, "edit dialog closed");
}

test("regression: held Enter repeats neither oscillate dialogs nor close visibility confirmation", async () => {
  const { page, tuneId } = await ensureBrowserSession();
  await openTunePage(page, tuneId);

  const launchers = [
    {
      label: "share dialog",
      selector: '.interact button[aria-haspopup="dialog"]',
      openQuery: `Boolean(document.querySelector("dialog[open]"))`,
      holdsAfterOpen: true,
    },
    {
      label: "MIDI download dialog",
      selector: '.interact button[aria-haspopup="dialog"]:last-of-type',
      openQuery: `Boolean(document.querySelector("dialog[open]"))`,
      holdsAfterOpen: false,
    },
    {
      label: "frame rate popover",
      selector: ".frameBtn",
      openQuery: `Boolean(document.querySelector("#ratePanel:popover-open"))`,
      holdsAfterOpen: false,
    },
  ];

  for (const launcher of launchers) {
    await page.eval(`document.querySelector(${JSON.stringify(launcher.selector)}).focus()`);
    await resetToggleLog(page);
    await page.keyDown("Enter");
    for (let i = 0; i < 6; i++) {
      await page.keyDown("Enter", { repeat: true });
    }
    await page.raf(2);
    const duringHold = await page.eval<boolean>(launcher.openQuery);
    const logDuringHold = await readToggleLog(page);
    assert.equal(duringHold, false, `${launcher.label} opened before Enter keyup`);
    assert.deepEqual(logDuringHold, [], `${launcher.label} toggled during Enter repeat`);

    await page.keyUp("Enter");
    await page.waitFor(launcher.openQuery, `${launcher.label} open after Enter keyup`);
    const logAfterRelease = await readToggleLog(page);
    assert.ok(
      logAfterRelease.some(([state]) => state === "open"),
      `${launcher.label} did not emit open event after Enter keyup`,
    );
    assert.equal(
      logAfterRelease.at(-1)?.[0],
      "open",
      `${launcher.label} did not stay open after release: ${JSON.stringify(logAfterRelease)}`,
    );
    // React Strict Mode (dev) の初回 mount/cleanup/remount を超えて反復開閉していないこと。
    assert.ok(
      logAfterRelease.length <= 3,
      `${launcher.label} oscillated on release: ${JSON.stringify(logAfterRelease)}`,
    );

    if (launcher.holdsAfterOpen) {
      await resetToggleLog(page);
      for (let i = 0; i < 4; i++) {
        await page.keyDown("Enter", { repeat: true });
      }
      await page.raf(2);
      await page.keyUp("Enter");
      await page.raf(2);
      assert.equal(
        await page.eval<boolean>(launcher.openQuery),
        true,
        `${launcher.label} closed during repeated Enter while open`,
      );
      assert.deepEqual(
        await readToggleLog(page),
        [],
        `${launcher.label} toggled during repeated Enter while open`,
      );
    }

    await page.pressKey("Escape");
    await page.waitFor(`!(${launcher.openQuery})`, `${launcher.label} closed on Escape`);
    await page.assertActiveElement(launcher.selector, `${launcher.label} focus restore`);
  }

  // 編集画面で公開範囲を変え、確認切替後に反復Enterが届いても閉じないことを検証する。
  await page.eval(`document.querySelector(".ownerActions .minor").click()`);
  await page.waitFor(`Boolean(document.querySelector("dialog[open] #titleField"))`, "edit dialog");
  await page.eval(
    `(() => {
      const input = document.querySelector("#titleField");
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(input, "E2E Regression Tune Draft");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      const radios = [...document.querySelectorAll('dialog[open] input[type="radio"]')];
      const unchecked = radios.find((r) => !r.checked);
      unchecked.click();
    })()`,
  );
  const editHeading = await page.eval<string>(
    `document.querySelector("dialog[open] h2").textContent`,
  );
  await page.eval(`document.querySelector('dialog[open] form button[type="submit"]').focus()`);
  await resetToggleLog(page);
  await page.keyDown("Enter");
  await page.waitFor(
    `document.querySelector("dialog[open] h2")?.textContent !== ${JSON.stringify(editHeading)}`,
    "visibility confirmation heading",
  );
  const confirmHeading = await page.eval<string>(
    `document.querySelector("dialog[open] h2").textContent`,
  );
  for (let i = 0; i < 6; i++) {
    await page.keyDown("Enter", { repeat: true });
  }
  await page.raf(2);
  await page.keyUp("Enter");
  await page.raf(2);
  assert.equal(
    await page.eval<string>(`document.querySelector("dialog[open] h2")?.textContent ?? ""`),
    confirmHeading,
    "visibility confirmation closed during repeated Enter",
  );
  assert.equal(
    (await readToggleLog(page)).filter(([state]) => state === "closed").length,
    0,
    "dialog emitted close event during repeated Enter",
  );

  // Escで編集画面に戻り、入力値が保たれていること。
  await page.pressKey("Escape");
  await page.waitFor(
    `document.querySelector("dialog[open] h2")?.textContent === ${JSON.stringify(editHeading)}`,
    "returned to edit heading on Escape",
  );
  assert.equal(
    await page.eval<string>(`document.querySelector("#titleField").value`),
    "E2E Regression Tune Draft",
    "edited title lost when backing out of confirmation",
  );
  await closeEditDialogIfOpen(page);
});

test("regression: viewer focus-visible never collapses deck controls in fullscreen or narrow width", async () => {
  const { page, tuneId } = await ensureBrowserSession();
  await openTunePage(page, tuneId);
  await page.waitFor(`Boolean(document.querySelector(".centerplay:enabled"))`, "player ready");

  async function assertDeckVisible(mode: string) {
    await page.eval(`document.querySelector(".centerplay").focus()`);
    await page.pressKey("Tab", { shift: true });
    await page.assertActiveElement(".viewer", `${mode} focus moved to viewer`);
    await page.pressKey(" ");
    await page.raf(2);
    // 再生開始でcenterplayへフォーカスが戻る経路でも.viewer側がfocus-visibleを維持する。
    await page.assertActiveElement(".viewer", `${mode} viewer stays focused after Space`);
    const snapshot = await page.eval<{
      focusVisible: boolean;
      line: { width: number; height: number } | null;
      seek: { width: number; height: number } | null;
    }>(
      `(() => {
        const viewer = document.querySelector(".viewer");
        const line = document.querySelector(".deck > .line")?.getBoundingClientRect();
        const seek = document.querySelector(".deck > .seek")?.getBoundingClientRect();
        return {
          focusVisible: Boolean(viewer?.matches(":focus-visible")),
          line: line ? { width: line.width, height: line.height } : null,
          seek: seek ? { width: seek.width, height: seek.height } : null,
        };
      })()`,
    );
    assert.equal(snapshot.focusVisible, true, `${mode}: .viewer must match :focus-visible`);
    assert.ok(
      snapshot.line && snapshot.line.width > 0 && snapshot.line.height > 0,
      `${mode}: .deck > .line collapsed: ${JSON.stringify(snapshot.line)}`,
    );
    assert.ok(
      snapshot.seek && snapshot.seek.width > 0 && snapshot.seek.height > 0,
      `${mode}: .deck > .seek collapsed: ${JSON.stringify(snapshot.seek)}`,
    );
    // 再生したまま次の測定へ進まないよう停止する。
    await page.pressKey(" ");
    await page.raf(2);
  }

  // 全画面 (デスクトップ幅)
  await page.eval(`document.querySelector(".expBtn").click()`);
  await page.waitFor(`Boolean(document.querySelector(".view.full"))`, "fullscreen entered");
  await page.raf(2);
  await assertDeckVisible("fullscreen");
  await page.pressKey("Escape");
  await page.waitFor(`!document.querySelector(".view.full")`, "fullscreen exited");

  // 狭幅 (640px以下)
  await page.setViewport(375, 740);
  await page.raf(3);
  await assertDeckVisible("narrow 375x740");
});

test("regression: tapping tag gap or hint focuses #tagField without removing tags", async () => {
  const { page, tuneId } = await ensureBrowserSession();
  await openTunePage(page, tuneId);
  await page.eval(`document.querySelector(".ownerActions .minor").click()`);
  await page.waitFor(`Boolean(document.querySelector("#tagField"))`, "tag field");

  // タグをもう1件追加し、複数タグと余白がある状態にする。
  await page.eval(`document.querySelector("#tagField").focus()`);
  await page.insertText("e2e-beta");
  await page.pressKey("Enter");
  await page.waitFor(
    `document.querySelectorAll("#tokens .token").length === 2`,
    "two tags rendered",
  );

  async function verifyPoints(mode: string, useTouch: boolean) {
    // 入力欄からフォーカスを外してから余白と説明文を押す。
    await page.eval(
      `document.querySelector(".dialogHead h2").setAttribute("tabindex", "-1"); document.querySelector(".dialogHead h2").focus();`,
    );
    await page.raf(2);

    const targets = await page.eval<{
      gap: { x: number; y: number; hitClass: string } | null;
      hint: { x: number; y: number } | null;
    }>(
      `(() => {
        const entry = document.querySelector(".tagEntry");
        const tokens = [...document.querySelectorAll("#tokens .token")];
        const toggle = document.querySelector(".tagToggle")?.getBoundingClientRect();
        const box = document.querySelector(".tagBox")?.getBoundingClientRect();
        const hint = document.querySelector("#tagHint");
        let gap = null;
        if (entry && tokens.length && box && toggle) {
          const last = tokens.at(-1).getBoundingClientRect();
          const rightLimit = toggle.left - 4;
          const x = Math.min(last.right + 12, rightLimit);
          const y = last.top + last.height / 2;
          if (x > last.right + 2 && x < rightLimit) {
            const hit = document.elementFromPoint(x, y);
            gap = { x, y, hitClass: hit?.className ?? hit?.id ?? hit?.tagName ?? "" };
          } else {
            const fieldRect = document.querySelector("#tagField").getBoundingClientRect();
            const fx = fieldRect.left + fieldRect.width / 2;
            const fy = fieldRect.top + fieldRect.height / 2;
            const hit = document.elementFromPoint(fx, fy);
            gap = { x: fx, y: fy, hitClass: hit?.className ?? hit?.id ?? hit?.tagName ?? "" };
          }
        }
        hint?.scrollIntoView({ block: "center" });
        const hr = hint?.getBoundingClientRect();
        return {
          gap,
          hint: hr ? { x: hr.left + Math.min(40, hr.width / 2), y: hr.top + hr.height / 2 } : null,
        };
      })()`,
    );
    assert.ok(targets.gap, `${mode}: missing tag gap coordinate`);
    assert.ok(targets.hint, `${mode}: missing #tagHint coordinate`);
    assert.ok(
      !String(targets.gap.hitClass).includes("token"),
      `${mode}: gap hit a token button (${targets.gap.hitClass})`,
    );

    if (useTouch) await page.tapAt(targets.gap.x, targets.gap.y);
    else await page.clickAt(targets.gap.x, targets.gap.y);
    await page.raf(2);
    assert.equal(
      await page.eval<number>(`document.querySelectorAll("#tokens .token").length`),
      2,
      `${mode}: clicking/tapping tag gap removed a tag`,
    );
    await page.assertActiveElement("#tagField", `${mode} tag gap focuses #tagField`);

    await page.eval(`document.querySelector(".dialogHead h2").focus()`);
    await page.raf(2);
    if (useTouch) await page.tapAt(targets.hint.x, targets.hint.y);
    else await page.clickAt(targets.hint.x, targets.hint.y);
    await page.raf(2);
    assert.equal(
      await page.eval<number>(`document.querySelectorAll("#tokens .token").length`),
      2,
      `${mode}: clicking/tapping #tagHint removed a tag`,
    );
    await page.assertActiveElement("#tagField", `${mode} #tagHint focuses #tagField`);
  }

  await verifyPoints("desktop click", false);

  await page.setViewport(375, 740, true);
  await page.setTouchEmulation(true);
  await page.raf(3);
  await verifyPoints("narrow touch tap", true);

  await page.setTouchEmulation(false);
  await closeEditDialogIfOpen(page);
});

test("regression: focus stays off BODY after like toggle and share URL copy", async () => {
  const { page, tuneId } = await ensureBrowserSession();
  await openTunePage(page, tuneId);

  // いいねの切替 (実API往復)
  const initialPressed = await page.eval<string>(
    `document.querySelector(".interact .heart").getAttribute("aria-pressed")`,
  );
  const nextPressed = initialPressed === "true" ? "false" : "true";
  await page.eval(`document.querySelector(".interact .heart").focus()`);
  await page.pressKey("Enter");
  await page.waitFor(
    `(() => {
      const btn = document.querySelector(".interact .heart");
      return btn && btn.getAttribute("aria-pressed") === ${JSON.stringify(nextPressed)} && !btn.getAttribute("aria-busy");
    })()`,
    "like toggle completed",
  );
  await page.assertActiveElement(".interact .heart", "like toggle kept focus");

  // 元のいいね状態へ戻す。
  await page.pressKey("Enter");
  await page.waitFor(
    `(() => {
      const btn = document.querySelector(".interact .heart");
      return btn && btn.getAttribute("aria-pressed") === ${JSON.stringify(initialPressed)} && !btn.getAttribute("aria-busy");
    })()`,
    "like toggle reverted",
  );
  await page.assertActiveElement(".interact .heart", "like revert kept focus");

  // 共有ダイアログのURLコピー
  await page.eval(`document.querySelector('.interact button[aria-haspopup="dialog"]').focus()`);
  await page.pressKey("Enter");
  await page.waitFor(
    `Boolean(document.querySelector("dialog[open] button.minor"))`,
    "share dialog copy button",
  );
  const introText = await page.eval<string>(
    `document.querySelector("dialog[open] p[aria-live]")?.textContent ?? ""`,
  );
  await page.eval(`document.querySelector("dialog[open] button.minor").focus()`);
  await page.pressKey("Enter");
  await page.waitFor(
    `(() => {
      const dialog = document.querySelector("dialog[open]");
      if (!dialog) return false;
      const text = dialog.querySelector("p[aria-live]")?.textContent ?? "";
      return text !== ${JSON.stringify(introText)} && !dialog.querySelector('[aria-busy="true"]');
    })()`,
    "share copy completed",
  );
  const focusAfterCopy = await page.eval<{
    tag: string;
    isManualInput: boolean;
    isCloseBtn: boolean;
  }>(
    `(() => {
      const el = document.activeElement;
      const manual = document.querySelector('dialog[open] input[type="url"]');
      const closeBtn = document.querySelector("dialog[open] button.minor");
      return {
        tag: el?.tagName ?? "null",
        isManualInput: Boolean(manual && el === manual),
        isCloseBtn: Boolean(closeBtn && el === closeBtn),
      };
    })()`,
  );
  assert.notEqual(focusAfterCopy.tag, "BODY", "share URL copy dropped focus to BODY");
  assert.ok(
    focusAfterCopy.isManualInput || focusAfterCopy.isCloseBtn,
    `unexpected focus after share copy: ${JSON.stringify(focusAfterCopy)}`,
  );
  await page.pressKey("Escape");
  await page.waitFor(`!document.querySelector("dialog[open]")`, "share dialog closed");
  await page.assertActiveElement(
    '.interact button[aria-haspopup="dialog"]',
    "share dialog focus restore",
  );
});
