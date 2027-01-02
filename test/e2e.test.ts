import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { ApiNamespaceClient } from "aws-cdk-blocks/client";
import { withAuth } from "aws-cdk-blocks/server";
import type { tunes as tunesType, users as usersType } from "../cdk-blocks/index.js";
import { encodeSmf } from "../lib/midi";
import { canExpandRoll } from "../lib/studio/grid";
import { createDefaultStudioProject } from "../lib/studio/project";
import { MIDI_CONTENT_TYPE } from "../lib/validation/schemas";
import { assertLocalBrowserUrl, CdpBrowser, type CdpPage } from "./cdp";
import { startFontReport, verifyBrowserFonts } from "./font-verification";

const isWin = process.platform === "win32";

const serverPort: number =
  JSON.parse(readFileSync("package.json", "utf-8")).blocks?.dev?.port ?? 3000;
const baseUrl = process.env.TEST_URL || `http://localhost:${serverPort}`;
let server: ChildProcess | null = null;
let api: Awaited<ReturnType<typeof connectApi>>;
let browserSession: BrowserSession | null = null;
let fontReport: ReturnType<typeof startFontReport> | undefined;

interface BrowserSession {
  browser: CdpBrowser;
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
  if (process.env.FONT_REPORT_PATH) fontReport = startFontReport();
  try {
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
  } catch (error) {
    fontReport?.fail(error);
    throw error;
  }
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

async function stopDevServer() {
  if (!server?.pid) return;
  const pid = server.pid;
  server = null;
  if (isWin) {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }
  if (!signalServer(pid, "SIGTERM") || (await waitForServerExit(pid, 15_000))) return;
  signalServer(pid, "SIGKILL");
  await waitForServerExit(pid, 2_000);
}

test.after(async () => {
  let cleanupError: unknown;
  try {
    if (browserSession) {
      const { browser, accountId, cookieHeader, tuneId } = browserSession;
      browserSession = null;
      try {
        await withAuth(() => api.tunes.remove(accountId, tuneId), cookieHeader);
      } catch (error) {
        cleanupError = error;
      } finally {
        await browser.close();
      }
    }
  } finally {
    await stopDevServer();
  }
  if (cleanupError) throw cleanupError;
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

test("browser renders the expected ChipTube fonts", async () => {
  await verifyBrowserFonts(baseUrl, undefined, fontReport);
});

test("home page renders the feed sort controls", async () => {
  const res = await fetch(baseUrl);
  assert.equal(res.status, 200);
  assert.ok(
    /<fieldset\b[^>]*aria-label="Sort order"/.test(await res.text()),
    "missing feed sort controls",
  );
});

test("signed-out visitors can read both policies from the home page in either language", async () => {
  for (const [locale, terms, privacy] of [
    ["en", "Terms of Use", "Privacy Policy"],
    ["ja", "利用規約", "プライバシーポリシー"],
  ]) {
    const headers = { cookie: `chiptube-display=${locale}.light.light` };
    const home = await fetch(baseUrl, { headers });
    assert.equal(home.status, 200);
    const footer = (await home.text()).match(/<footer\b[^>]*>[\s\S]*?<\/footer>/)?.[0];
    assert.ok(footer);
    assert.ok(footer.includes("ChipTube") && footer.includes("MIDI"));
    for (const [path, title] of [
      ["/terms", terms],
      ["/privacy", privacy],
    ]) {
      assert.match(footer, new RegExp(`<a [^>]*href="${path}"[^>]*>${title}</a>`));
      const page = await fetch(new URL(path, baseUrl), { headers });
      assert.equal(page.status, 200);
      assert.equal(page.redirected, false);
      const html = await page.text();
      assert.ok(html.includes(`<h1>${title}</h1>`));
      assert.ok(html.includes(`<h2>${locale === "ja" ? "お問い合わせ" : "Contact"}</h2>`));
      assert.ok(html.includes('href="https://github.com/malvaceae"'));
    }
  }
});

test("metadata localizes crawler HTML and isolates search and Studio project URLs", async () => {
  const getHead = async (path: string, locale: "en" | "ja") => {
    const response = await fetch(new URL(path, baseUrl), {
      headers: { cookie: `chiptube-display=${locale}.dark.dark`, "user-agent": "Twitterbot" },
    });
    const head = (await response.text()).match(/<head>[\s\S]*?<\/head>/)?.[0] ?? "";
    assert.equal(response.status, path.startsWith("/watch") ? 404 : 200);
    assert.equal([...head.matchAll(/<title>/g)].length, 1);
    return head;
  };

  const home = await getHead("/?sort=popular", "ja");
  assert.match(home, /<title>ChipTube<\/title>/);
  assert.match(home, /name="description" content="SoundFontでMIDI作品を聴き/);
  assert.match(home, /rel="canonical" href="https:\/\/chiptu\.be\/"/);
  assert.doesNotMatch(home, /name="robots"[^>]*noindex/);

  const search = await getHead("/?q=%3C%26%20%F0%9F%8E%B5&q=ignored", "en");
  assert.match(search, /<title>Search · &lt;&amp; 🎵 \| ChipTube<\/title>/);
  const project = await getHead("/studio?v=PrivateABC", "ja");
  assert.match(project, /<title>スタジオ \| ChipTube<\/title>/);
  const missing = await getHead("/watch?v=FakeABC123&v=OtherABC456", "ja");
  assert.match(missing, /<title>ページを表示できません \| ChipTube<\/title>/);
  assert.match(
    missing,
    /name="description" content="このページは見つからないか、表示できません。"/,
  );
  for (const head of [search, project, missing]) {
    assert.equal([...head.matchAll(/name="robots"/g)].length, 1);
    assert.match(head, /name="robots" content="noindex/);
    assert.doesNotMatch(head, /rel="canonical"|property="og:|PrivateABC|FakeABC123/);
  }
});
test("language switching and upload history keep client metadata current", async () => {
  const browser = await CdpBrowser.launch();
  try {
    const page = await browser.openPage(1280, 800);
    await page.goto(new URL("/", baseUrl).href);
    await page.waitFor(
      `document.querySelector(".user") && document.querySelector('link[rel="canonical"]')?.href === "https://chiptu.be/"`,
      "home metadata",
    );
    await page.eval(`document.querySelector(".user").click()`);
    const language = `[...document.querySelectorAll("#accountPanel button")].find(b => b.textContent.includes("Language"))`;
    await page.waitFor(`Boolean(${language})`, "language option");
    await page.eval(`${language}.click()`);
    await page.waitFor(
      `document.documentElement.lang === "ja" &&
       document.querySelector('meta[name="description"]')?.content.startsWith("SoundFontで") &&
       document.querySelector('meta[property="og:description"]')?.content.startsWith("SoundFontで")`,
      "Japanese home metadata",
    );
    await page.eval(`document.querySelector('.top a[href="/upload"]').click()`);
    await page.waitFor(
      `location.pathname === "/upload" && document.title === "MIDIを投稿 | ChipTube" &&
       document.querySelector('meta[name="robots"]')?.content.includes("noindex") &&
       !document.querySelector('link[rel="canonical"], meta[property="og:url"], script[type="application/ld+json"]')`,
      "localized upload overlay metadata",
    );
    assert.equal(await page.eval(`document.querySelectorAll("title").length`), 1);
    await page.pressKey("Escape");
    await page.waitFor(
      `location.pathname === "/" && document.title === "ChipTube" &&
       document.querySelector('link[rel="canonical"]')?.href === "https://chiptu.be/" &&
       Boolean(document.querySelector('script[type="application/ld+json"]'))`,
      "home metadata restored",
    );
  } finally {
    await browser.close();
  }
});
test("missing watch and profile metadata follows a same-document language switch", async () => {
  const browser = await CdpBrowser.launch();
  try {
    const page = await browser.openPage(1280, 800);
    for (const path of ["/watch?v=FakeABC1234", "/@nosuchuser_x"]) {
      await page.goto(new URL(path, baseUrl).href);
      await page.waitFor(`Boolean(document.querySelector(".user"))`, "missing page account menu");
      await page.eval(`document.querySelector(".user").click()`);
      const language = `[...document.querySelectorAll("#accountPanel button")].find(b => /Language|表示言語/.test(b.textContent))`;
      await page.waitFor(`Boolean(${language})`, "language option");
      await page.eval(`${language}.click()`);
      const ja = path.startsWith("/watch");
      await page.waitFor(
        `document.title === ${JSON.stringify(ja ? "ページを表示できません | ChipTube" : "Page unavailable | ChipTube")} &&
         document.querySelector('meta[name="description"]')?.content === ${JSON.stringify(ja ? "このページは見つからないか、表示できません。" : "This page is unavailable.")}`,
        "localized missing metadata",
      );
      assert.equal(await page.eval(`document.querySelectorAll("title").length`), 1);
    }
  } finally {
    await browser.close();
  }
});

test("watch clears unpublished metadata in place and restores public metadata on navigation", async () => {
  const { accountId, cookieHeader, tuneId } = await ensureBrowserSession();
  const browser = await CdpBrowser.launch();
  const path = "/watch?v=" + tuneId;
  const publicMetadata = `document.title === "E2E Regression Tune | ChipTube" &&
    document.querySelector('link[rel="canonical"]')?.href === ${JSON.stringify("https://chiptu.be" + path)} &&
    document.querySelector('meta[property="og:url"]') &&
    !document.querySelector('meta[name="robots"]')`;
  const privateMetadata = `document.querySelectorAll('meta[name="robots"]').length === 1 &&
    document.querySelector('meta[name="robots"]')?.content.includes("noindex") &&
    !document.querySelector('link[rel="canonical"], meta[property^="og:"], meta[name^="twitter:"]')`;
  const visibility = (status: "published" | "draft") =>
    withAuth(() => api.tunes.update(accountId, { id: tuneId, status }), cookieHeader);
  try {
    const page = await browser.openPage(1280, 800);
    await page.goto(new URL(path, baseUrl).href);
    await page.waitFor(
      `${publicMetadata} && document.querySelector(".centerplay:not(:disabled)") !== null`,
      "public watch",
    );
    await visibility("draft");
    await page.eval(`document.querySelector(".centerplay").click()`);
    await page.waitFor(
      `document.title === "Page unavailable | ChipTube" && ${privateMetadata}`,
      "unpublished metadata cleared",
    );
    await page.eval(`document.querySelector('.top a[href="/upload"]').click()`);
    await page.waitFor(`document.title === "Upload MIDI | ChipTube"`, "upload metadata");
    await page.pressKey("Escape");
    await page.waitFor(
      `document.title === "Page unavailable | ChipTube" && ${privateMetadata}`,
      "private metadata restored",
    );
    await withBrowserPage(async (ownerPage) => {
      await ownerPage.goto(new URL(path, baseUrl).href);
      await ownerPage.waitFor(
        `document.title === "Draft | ChipTube" && ${privateMetadata}`,
        "confirmed draft metadata",
      );
    });
    await page.eval(`document.querySelector('main a[href="/"]').click()`);
    await page.waitFor(
      `document.title === "ChipTube" && document.querySelector('link[rel="canonical"]')?.href === "https://chiptu.be/"`,
      "public home metadata",
    );
    await visibility("published");
    await page.eval("history.back()");
    await page.waitFor(
      `location.pathname === "/watch" && ${publicMetadata}`,
      "public watch metadata restored",
    );
  } finally {
    await visibility("published");
    await browser.close();
  }
});
test("Studio wraps the clock in the same layout as a change of text size", async () => {
  const browser = await CdpBrowser.launch();
  try {
    const page = await browser.openPage(320, 600);
    await page.goto(new URL("/studio", baseUrl).href);
    await page.waitFor('document.querySelector("#stamp") !== null', "Studio clock");
    await page.eval("document.fonts.ready.then(() => true)");
    const rows = await page.eval<boolean[]>(`(() => {
      const stamp = document.querySelector("#stamp");
      const clock = stamp.closest("label");
      const play = document.querySelector(".tools .pack");
      const settings = document.querySelector(".tools .smProject");
      const size = parseFloat(getComputedStyle(stamp).fontSize);
      return [1, 1.3, 1].map(scale => {
        stamp.style.fontSize = size * scale + "px";
        const field = clock.getBoundingClientRect();
        const left = play.getBoundingClientRect();
        const right = settings.getBoundingClientRect();
        return scale === 1
          ? field.top === left.top && field.left >= left.right && field.right <= right.left
          : field.top >= left.bottom && field.left === left.left && field.right === right.right;
      });
    })()`);
    assert.deepEqual(rows, [true, true, true]);
  } finally {
    await browser.close();
  }
});

test("Studio keeps the ruler and playable rows in place from the initial HTML", async () => {
  const browser = await CdpBrowser.launch();
  try {
    const page = await browser.openPage(568, 240);
    await page.send("Network.setCacheDisabled", { cacheDisabled: true });
    const url = new URL("/studio", baseUrl).href;
    const geometry = () =>
      page.eval<number[]>(`(async () => {
        await document.fonts.ready;
        const ruler = document.querySelector(".ruler").getBoundingClientRect();
        const matrix = document.querySelector(".matrix");
        const clock = document.querySelector(".clockField").getBoundingClientRect();
        return [ruler.top, matrix.clientHeight - ruler.height, clock.x, clock.y, clock.width];
      })()`);
    for (const [width, height, inset, bottom, pitch] of [
      [568, 240, 59, 21, 26],
      [480, 320, 59, 21, 26],
      [812, 375, 47, 21, 20],
      [759, 390, 0, 0, 26],
      [320, 200, 0, 0, 26],
      [760, 390, 0, 0, 20],
      [959, 560, 0, 0, 20],
      [960, 560, 0, 0, 20],
    ]) {
      const size = width + "×" + height;
      await page.setViewport(width, height, !!inset);
      await page.setTouchEmulation(!!inset);
      await page.send("Emulation.setSafeAreaInsetsOverride", {
        insets: { left: inset, right: inset, bottom, top: 0 },
      });
      await page.send("Network.setBlockedURLs", { urls: ["*/_next/static/*.js*"] });
      await page.goto(url);
      await page.waitFor('!!document.querySelector(".pendingRoll")', "Studio skeleton");
      const enlarge = async () => {
        await page.eval(`document.querySelectorAll(".metrics input, .metrics .fieldSpace").forEach(field => {
          field.style.fontSize = "32px";
        })`);
        await page.raf();
        assert.equal(await page.eval('document.querySelector(".rollControls").scrollTop'), 0);
      };
      if (width === 480) await enlarge();
      const initial = await geometry();
      if (width === 568) {
        // 目盛りと1音分を残して音色行がちょうど入る高さの前後を往復する。
        for (const h of [270, 272, 320, 240]) {
          await page.setViewport(width, h, true);
          await page.raf();
          const [top, usable] = await geometry();
          assert.equal(top, h < 272 ? 143 : 189, `ruler at 568×${h}`);
          assert.equal(usable, h - bottom - top - 36);
        }
      }
      await page.send("Network.setBlockedURLs", { urls: [] });
      await page.goto(url);
      await page.waitFor('!!document.querySelector("#stamp")', "Studio editor");
      await page.raf();
      if (width === 480) await enlarge();
      const editor = await geometry();
      assert.deepEqual(editor, initial, size);
      assert.ok(editor[1] >= pitch, size);
      if (width === 568) {
        await page.eval('document.querySelector(".pickPart").focus()');
        await page.raf();
        assert.equal(
          await page.eval(`(() => {
          const part = document.querySelector(".pickPart");
          const box = part.getBoundingClientRect();
          return [1, box.height / 2, box.height - 1].every(dy =>
            part.contains(document.elementFromPoint(box.x + box.width / 2, box.y + dy)));
        })()`),
          true,
        );
        await page.eval('document.querySelector("#stamp").focus()');
        await page.raf();
        assert.deepEqual(await geometry(), initial);
      }
    }
  } finally {
    await browser.close();
  }
});

test("Studio expand eligibility agrees across restore and live layouts", async () => {
  const browser = await CdpBrowser.launch();
  try {
    const page = await browser.openPage(600, 820);
    const url = new URL("/studio", baseUrl).href;
    await page.send("Network.setCacheDisabled", { cacheDisabled: true });
    const sizes = [
      [479, 400, false],
      [480, 479, true],
      [480, 480, false],
      [481, 480, true],
      [959, 480, true],
      [959, 481, false],
      [960, 480, false],
    ] as const;
    const visible = (selector: string) =>
      page.eval<boolean>(
        `!!document.querySelector(${JSON.stringify(selector)})?.getClientRects().length`,
      );

    for (const restoring of [true, false]) {
      await page.setViewport(600, 820, false);
      await page.setTouchEmulation(false);
      await page.send("Network.setBlockedURLs", {
        urls: restoring ? ["*/_next/static/*.js*"] : [],
      });
      await page.goto(url);
      await page.waitFor(
        `!!document.querySelector(${JSON.stringify(restoring ? ".pendingRoll" : "#stamp")})`,
        restoring ? "Studio skeleton" : "Studio editor",
      );
      const command = restoring ? ".expandRoll.placeholder" : "button.expandRoll";
      for (const coarse of [true, false]) {
        await page.setTouchEmulation(coarse);
        for (const [width, height, compact] of sizes) {
          await page.setViewport(width, height, false);
          await page.raf(3);
          const label = `${command}, ${width}×${height}, ${coarse ? "coarse" : "fine"}`;
          assert.equal(await page.eval('matchMedia("(pointer: coarse)").matches'), coarse, label);
          assert.equal(await visible(command), coarse && compact, label);
          // 選択音のスクロール判定は同じ寸法を使い、ポインターの種類には依存しない。
          assert.equal(canExpandRoll({ width, height }, true), compact, label);
        }
      }
    }

    await page.setTouchEmulation(true);
    await page.setViewport(600, 820, false);
    await page.raf(3);
    const timing = ".tools .numbers input";
    await page.eval(`document.querySelector(${JSON.stringify(timing)}).focus()`);
    await page.assertActiveElement(timing, "timing field before keyboard shrink");
    await page.setViewport(600, 364, false);
    await page.raf(3);
    assert.equal(await visible("button.expandRoll"), false, "same-width shrink while typing");
    await page.assertActiveElement(timing, "timing field after keyboard shrink");
    await page.setViewport(820, 375, false);
    await page.raf(3);
    assert.equal(await visible("button.expandRoll"), true, "rotation while typing");
  } finally {
    await browser.close();
  }
});

test("Studio grid panel moves beside the trigger and back on resize", async () => {
  const browser = await CdpBrowser.launch();
  try {
    const page = await browser.openPage(1280, 420);
    const url = new URL("/studio", baseUrl).href;
    await page.send("Network.setCookie", {
      name: "chiptube-display",
      value: "ja.light.light",
      url,
    });
    await page.goto(url);
    await page.waitFor('!!document.querySelector("#stamp")', "Studio editor");
    await page.eval(
      'document.fonts.ready.then(() => document.querySelector(".snapValue").focus())',
    );
    await page.pressKey("Enter");
    await page.waitFor('!!document.querySelector("#toolPanel:popover-open .gridOptions")', "Grid");
    for (const [width, height] of [
      [1280, 420],
      [1280, 220],
      [1280, 420],
      [375, 220],
    ] as const) {
      await page.setViewport(width, height);
      await page.raf(3);
      const state = await page.eval<{
        gap: number;
        rightOffset: number;
        inside: boolean;
        hit: boolean;
      }>(`(() => {
        const trigger = document.querySelector(".snapValue").getBoundingClientRect();
        const panel = document.querySelector("#toolPanel").getBoundingClientRect();
        const active = document.activeElement;
        const rect = active.getBoundingClientRect();
        return {
          gap: innerHeight === 220 ? trigger.left - panel.right : panel.top - trigger.bottom,
          rightOffset: panel.right - trigger.right,
          inside: panel.top >= 8 && panel.bottom <= innerHeight - 8,
          hit: !!active.closest(".gridOptions") && active.contains(
            document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
          ),
        };
      })()`);
      if (width === 1280) assert.ok(Math.abs(state.gap - 5) < 1, `grid panel gap at ${height}px`);
      if (width === 1280 && height === 420) {
        assert.ok(
          Math.abs(state.rightOffset) < 1,
          `grid panel right offset: ${state.rightOffset}px`,
        );
      }
      assert.ok(state.inside && state.hit, `grid panel reach at ${width}×${height}`);
    }
    await page.pressKey("Escape");
    await page.assertActiveElement(".snapValue", "grid opener after resize");
  } finally {
    await browser.close();
  }
});

test("Studio tool panels open next to their triggers and return keyboard focus", async () => {
  const browser = await CdpBrowser.launch();
  try {
    for (const { trigger, tool, height, above } of [
      { trigger: ".guideBtn", tool: "help", height: 720, above: true },
      { trigger: ".snapValue", tool: "grid", height: 800, above: false },
      { trigger: ".editTrigger", tool: "edit", height: 800, above: false },
    ]) {
      const page = await browser.openPage(1280, height);
      const url = new URL("/studio", baseUrl).href;
      await page.send("Network.setCookie", {
        name: "chiptube-display",
        value: "ja.light.light",
        url,
      });
      await page.goto(url);
      await page.waitFor('!!document.querySelector("#stamp")', "Studio editor");
      await page.eval("document.fonts.ready.then(() => undefined)");

      const selector = JSON.stringify(trigger);
      await page.eval(`document.querySelector(${selector}).focus()`);
      await page.assertActiveElement(trigger, `${tool} opener`);
      await page.pressKey("Enter");
      const panel = `#toolPanel:popover-open[data-tool="${tool}"]`;
      await page.waitFor(`!!document.querySelector(${JSON.stringify(panel)})`, tool);
      await page.raf(3);
      const state = await page.eval<{
        gap: number;
        inside: boolean;
        hit: boolean;
      }>(`(() => {
        const content = document.querySelector(${JSON.stringify(panel)});
        const rect = content.getBoundingClientRect();
        const opener = document.querySelector(${selector}).getBoundingClientRect();
        const active = document.activeElement;
        const button = active.getBoundingClientRect();
        return {
          gap: ${above} ? opener.top - rect.bottom : rect.top - opener.bottom,
          inside: rect.left >= 0 && rect.top >= 0 &&
            rect.right <= innerWidth && rect.bottom <= innerHeight,
          hit: active.matches("button") && content.contains(active) && active.contains(
            document.elementFromPoint(button.x + button.width / 2, button.y + button.height / 2)
          ),
        };
      })()`);
      assert.ok(Math.abs(state.gap - 5) < 1, tool + " panel gap: " + state.gap + "px");
      assert.ok(state.inside && state.hit, `${tool} panel bounds and focused button hit`);
      await page.pressKey("Escape");
      await page.waitFor('!document.querySelector("#toolPanel:popover-open")', `closed ${tool}`);
      await page.assertActiveElement(trigger, `${tool} opener after Escape`);
    }
  } finally {
    await browser.close();
  }
});

test("Studio Edit keeps a visible focused row in view when its panel shrinks", async () => {
  const browser = await CdpBrowser.launch();
  try {
    const page = await browser.openPage(1280, 800);
    const url = new URL("/studio", baseUrl).href;
    await page.send("Network.setCookie", {
      name: "chiptube-display",
      value: "ja.light.light",
      url,
    });
    await page.goto(url);
    await page.waitFor('!!document.querySelector("#stamp")', "Studio editor");
    await page.eval(
      'document.fonts.ready.then(() => document.querySelector(".editTrigger").focus())',
    );
    await page.pressKey("Enter");
    await page.waitFor('!!document.querySelector("#toolPanel:popover-open")', "Edit");
    await page.eval(
      '[...document.querySelectorAll("#toolPanel .menu button")].find(row => row.textContent.trim() === "先頭に戻る").focus()',
    );
    const state = () =>
      page.eval<{
        hit: boolean;
        top: number;
        x: number;
        y: number;
        row: string;
        pageTop: number;
      }>(`(() => {
        const panel = document.querySelector("#toolPanel:popover-open");
        const active = document.activeElement;
        const box = panel.getBoundingClientRect();
        const rect = active.getBoundingClientRect();
        return {
          hit: active.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)),
          top: panel.scrollTop, x: box.x + 25, y: box.y + 70,
          row: active.textContent.trim(), pageTop: scrollY
        };
      })()`);
    const wide = await state();
    assert.ok(wide.hit);
    assert.equal(wide.top, 0);
    await page.setViewport(1280, 240);
    await page.raf(3);
    const short = await state();
    assert.ok(short.hit && short.top > 0);
    assert.equal(short.row, wide.row);
    assert.equal(short.pageTop, wide.pageTop);

    await page.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: short.x,
      y: short.y,
      deltaX: 0,
      deltaY: -140,
    });
    await page.waitFor(
      `document.querySelector("#toolPanel").scrollTop < ${short.top}`,
      "panel scrolled",
    );
    const manual = await state();
    assert.equal(manual.hit, false);
    await page.setViewport(1280, 220);
    await page.raf(3);
    const resized = await state();
    assert.equal(resized.top, manual.top);
    assert.equal(resized.row, wide.row);
    assert.equal(resized.pageTop, wide.pageTop);
    await page.pressKey("Escape");
    await page.assertActiveElement(".editTrigger", "Edit opener after Escape");
  } finally {
    await browser.close();
  }
});

test("Studio project replacement preserves keyboard focus on the menu opener", async () => {
  const browser = await CdpBrowser.launch();
  try {
    const page = await browser.openPage(568, 320);
    const url = new URL("/studio", baseUrl).href;
    await page.setViewport(568, 320, true);
    await page.setTouchEmulation(true);
    await page.send("Network.setCookie", {
      name: "chiptube-display",
      value: "ja.light.light",
      url,
    });
    await page.goto(url);
    await page.waitFor('!!document.querySelector("#stamp")', "Studio editor");
    const settings = '.tools button[aria-label="編集設定"]';
    const title = '.workTop button[aria-label="端末のプロジェクト"]';
    const keyRow = () =>
      page.eval<number>(
        `[...document.querySelectorAll(".keys button")].findIndex(key => key.tabIndex === 0)`,
      );
    const tabTo = async (condition: string, label: string) => {
      for (let i = 0; i < 40; i++) {
        if (await page.eval<boolean>(condition)) return;
        await page.pressKey("Tab");
      }
      assert.fail(label + " was not reached by Tab");
    };
    const tabToSelector = (selector: string) =>
      tabTo(`document.activeElement.matches(${JSON.stringify(selector)})`, selector);
    const tabToButton = (container: string, text: string) =>
      tabTo(
        `document.activeElement.matches(${JSON.stringify(container + " button")}) &&
          document.activeElement.textContent.trim() === ${JSON.stringify(text)}`,
        text,
      );
    for (const [opener, action, tracks] of [
      [settings, null, 3],
      [settings, "新規プロジェクト", 1],
      [settings, "テンプレートから新規作成", 3],
      [settings, "無題のプロジェクト", 1],
      [title, "新規プロジェクト", 1],
    ] as const) {
      await tabToSelector(".keys button[tabindex='0']");
      const row = await keyRow();
      await page.pressKey("ArrowDown");
      assert.equal(await keyRow(), row + 1);
      await tabToSelector(opener);
      await page.eval(`void Object.assign(window, {
        studioOpener: document.activeElement,
        studioMatrix: document.querySelector(".matrix")
      })`);
      await page.pressKey("Enter");
      if (opener === settings) {
        await page.waitFor('!!document.querySelector("#toolPanel:popover-open")', "Edit settings");
        await tabToButton("#toolPanel", "端末のプロジェクト");
        await page.pressKey("Enter");
      }
      await page.waitFor('!!document.querySelector("dialog[open]")', "Local projects");
      if (action) {
        await tabToButton("dialog[open]", action);
        await page.pressKey("Enter");
      } else await page.pressKey("Escape");
      await page.waitFor('!document.querySelector("dialog[open]")', "Local projects closed");
      await page.assertActiveElement(opener, action ?? "cancel");
      assert.equal(await page.eval("document.activeElement === window.studioOpener"), true);
      assert.equal(
        await page.eval('document.querySelector(".matrix") !== window.studioMatrix'),
        action !== null,
      );
      assert.equal(await page.eval('document.querySelectorAll(".rack .strip").length'), tracks);
      assert.equal(await keyRow(), action ? 9 : row + 1);
      await page.pressKey("Tab");
      await page.raf();
      await page.assertActiveElement(
        opener === settings ? ".pickPart" : '.workTop button[aria-label="編集面を広げる"]',
        "next Tab after Local projects",
      );
    }
  } finally {
    await browser.close();
  }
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
  for (const path of [
    "/watch?v=" + id,
    "/watch",
    "/watch?v=",
    "/watch?v=%3Cbad%3E",
    "/users/%3Cbad%3E",
    "/tunes/" + id,
    "/tunes/%3Cbad%3E",
    "/@%3Cbad%3E",
    "/@ab",
    "/@missing-" + crypto.randomUUID().slice(0, 8),
    "/@music/extra",
    "/@music%2Fother",
  ]) {
    const response = await fetch(new URL(path, baseUrl), { redirect: "manual" });
    assert.equal(response.status, 404, path);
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
    () => users.updateProfile("test", { avatar: null }),
    () => users.listMyTunes("test"),
    () => users.listMyLikes("test"),
    () => tunes.open("test", "test"),
    () => tunes.canPlay("test", "test"),
    () => tunes.download("test", "test"),
    () => tunes.listComments("test", "test"),
  ])
    await assert.rejects(call, { status: 401 });
});

async function signInAsComposer(page: CdpPage, returnPath: string) {
  const origin = assertLocalBrowserUrl(baseUrl).origin;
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
    `location.origin === ${JSON.stringify(origin)} && location.pathname === ${JSON.stringify(returnPath)} && !location.search && document.readyState === "complete"`,
    "return from stubIdp",
  );
}

async function createTestTune(
  accountId: string,
  cookieHeader: string,
  title: string,
  status: "published" | "draft",
) {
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
    () => api.tunes.requestUpload(accountId, { fileSize: midi.length }),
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
  return withAuth(
    () =>
      api.tunes.create(accountId, {
        uploadId: upload.uploadId,
        title,
        description: "Synthetic tune for regression tests.",
        tags: ["e2e-alpha"],
        status,
      }),
    cookieHeader,
  );
}

async function ensureBrowserSession(): Promise<BrowserSession> {
  if (browserSession) return browserSession;
  const origin = assertLocalBrowserUrl(baseUrl).origin;
  assertLocalBrowserUrl(api.url);
  const browser = await CdpBrowser.launch();
  let page: CdpPage | null = null;
  try {
    page = await browser.openPage(1280, 800);
    await browser.grantPermissions(origin, ["clipboardReadWrite", "clipboardSanitizedWrite"]);
    await page.goto(new URL("/", baseUrl).href);
    await signInAsComposer(page, "/");

    const cookies = await page.getCookies([baseUrl, api.url]);
    const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    assert.ok(cookieHeader.length > 0, "expected session cookies after sign-in");

    const me = await withAuth(() => api.users.me(), cookieHeader);
    assert.ok(me && !me.deleting, "expected signed-in Demo Composer account");

    const created = await createTestTune(me.id, cookieHeader, "E2E Regression Tune", "published");
    await page.close();
    page = null;
    browserSession = { browser, accountId: me.id, cookieHeader, tuneId: created.id };
    return browserSession;
  } catch (error) {
    await page?.close();
    await browser.close();
    throw error;
  }
}

async function withBrowserPage<T>(fn: (page: CdpPage, tuneId: string) => Promise<T>): Promise<T> {
  const { browser, tuneId } = await ensureBrowserSession();
  const page = await browser.openPage(1280, 800);
  try {
    return await fn(page, tuneId);
  } finally {
    await page.close();
  }
}

test("the media bucket accepts browser PUT only for the signed MIDI type, size and upload key", async () => {
  const { accountId, cookieHeader } = await ensureBrowserSession();
  const fileSize = 24;
  const { uploadId, uploadHandle } = await withAuth(
    () => api.tunes.requestUpload(accountId, { fileSize }),
    cookieHeader,
  );
  try {
    const url = new URL(
      typeof uploadHandle.getUrl === "function"
        ? uploadHandle.getUrl()
        : (uploadHandle as unknown as { url: string }).url,
    );
    assert.ok(url.pathname.includes("/uploads/"));
    const put = (target: URL, type: string, size: number) =>
      fetch(target, { method: "PUT", headers: { "Content-Type": type }, body: Buffer.alloc(size) });
    assert.equal((await put(url, "image/png", fileSize)).status, 403);
    assert.equal((await put(url, MIDI_CONTENT_TYPE, fileSize + 1)).ok, false);
    const other = new URL(url);
    other.pathname = other.pathname.replace("/uploads/", "/avatars/");
    assert.equal((await put(other, MIDI_CONTENT_TYPE, fileSize)).status, 403);
  } finally {
    await withAuth(() => api.tunes.cancelUpload(accountId, uploadId), cookieHeader);
  }
});

test("profile picture preview, save, public display, fallback and deletion", async () => {
  const { accountId, cookieHeader } = await ensureBrowserSession();
  const me = await withAuth(() => api.users.me(), cookieHeader);
  assert.ok(me && !me.avatar);
  await assert.rejects(
    withAuth(() => api.users.updateProfile("other", { avatar: null }), cookieHeader),
    { status: 409 },
  );
  const privateHost = "private.example.test";
  const session = await fetch(new URL("/cdk-blocks/auth/session", api.url), {
    headers: { cookie: cookieHeader },
  });
  assert.equal(session.status, 200);
  assert.ok(!(await session.text()).includes(privateHost));
  const state = await withAuth(
    () =>
      ApiNamespaceClient<Pick<typeof import("../cdk-blocks/index").authApi, "getAuthState">>(
        "authApi",
        {
          url: api.url,
        },
      ).getAuthState(),
    cookieHeader,
  );
  assert.equal(state.state, "signedIn");
  assert.ok(!JSON.stringify(state).includes(privateHost));
  const publicUser = async () => (await api.users.getByUsername(me.username))!.profile;
  try {
    await withBrowserPage(async (page) => {
      const settings = new URL("/settings?tab=profile", baseUrl).href;
      await page.goto(settings);
      const image = 'document.querySelector(".profileImage img")';
      const save = 'document.querySelector(".profileSettings button[type=submit]")';
      await page.waitFor(
        'document.querySelector(".profileImage svg")?.getBoundingClientRect().width === 80',
        "80px fallback",
      );
      await page.eval(`(async()=>{
        const picker=document.querySelector(".profileImage input");
        let opened = false;
        picker.addEventListener("click", event => {event.preventDefault(); opened = true;}, {once:true});
        document.querySelector(".profileImage button").click();
        if(!opened) throw new Error("Picker not opened");
        const canvas=document.createElement("canvas");
        const ctx=canvas.getContext("2d");
        ctx.fillStyle="red";
        ctx.fillRect(0,0,300,150);
        const blob=await new Promise(resolve=>canvas.toBlob(resolve));
        const files=new DataTransfer();
        files.items.add(new File([blob],"sample.png",{type:"image/png"}));
        picker.files=files.files;
        picker.dispatchEvent(new Event("change",{bubbles:true}));
      })()`);
      await page.waitFor(image + "?.naturalWidth === 80", "preview");
      assert.equal((await publicUser()).avatar, null);
      await page.eval(save + ".click()");
      await page.waitFor(
        'document.querySelector(".user img")?.naturalWidth === 80',
        "saved header",
      );
      const profile = await publicUser();
      assert.ok(profile.avatar && new URL(profile.avatar).pathname.includes("/avatars/"));
      const png = await fetch(profile.avatar);
      assert.equal(png.status, 200);
      assert.equal(png.headers.get("content-type"), "image/png");
      assert.equal(Buffer.from(await png.arrayBuffer()).readUInt32BE(16), 80);
      assert.ok(!JSON.stringify(profile).includes(privateHost));
      await page.goto(new URL("/@" + me.username, baseUrl).href);
      await page.waitFor(
        'document.querySelector(".byline img")?.naturalWidth === 80',
        "public picture",
      );
      await page.waitFor(
        'document.querySelector(".avatarBtn img")?.naturalWidth === 80',
        "profile card",
      );
      // 秒単位の署名が切り替わってから遅延読み込み時の失効を再現する。
      await sleep(1100);
      await page.eval(`{
        const img = document.querySelector(".byline img");
        window.priorImage = img.src;
        img.dispatchEvent(new Event("error"));
      }`);
      await page.waitFor(
        'document.querySelector(".byline img")?.naturalWidth === 80 && document.querySelector(".byline img").src !== window.priorImage',
        "renewed picture",
      );
      await page.eval('document.querySelector(".byline img").dispatchEvent(new Event("error"))');
      await page.waitFor(
        '!!document.querySelector(".byline svg.avatar")',
        "failed picture fallback",
      );
      await page.goto(settings);
      await page.waitFor(image + "?.naturalWidth === 80", "stored picture");
      await page.eval('document.querySelector(".profileImage .danger").click()');
      assert.ok(
        new URL((await publicUser()).avatar!).pathname === new URL(profile.avatar).pathname,
      );
      await page.eval(save + ".click()");
      await page.waitFor('!!document.querySelector(".user svg.avatar")', "deleted picture");
      assert.equal((await publicUser()).avatar, null);
      assert.equal((await fetch(profile.avatar)).ok, false);
    });
  } finally {
    if ((await publicUser()).avatar)
      await withAuth(() => api.users.updateProfile(accountId, { avatar: null }), cookieHeader);
  }
});

test("profile settings show the URL notice only while the username differs", async () => {
  const { accountId, cookieHeader } = await ensureBrowserSession();
  const previous = await withAuth(() => api.users.me(), cookieHeader);
  assert.ok(previous);
  const alternate = "profile-" + crypto.randomUUID().slice(0, 8);
  try {
    await withBrowserPage(async (page) => {
      await page.goto(new URL("/settings?tab=profile", baseUrl).href);
      await page.waitFor('Boolean(document.querySelector("#username"))', "profile form");
      const notice = 'document.querySelector("#usernameRenameNotice").textContent';
      const save = 'document.querySelector("main button[type=submit]")';
      async function fill(selector: string, value: string) {
        await page.eval(`(() => {
          const input = document.querySelector(${JSON.stringify(selector)});
          input.focus();
          input.select();
        })()`);
        await page.send("Input.insertText", { text: value });
      }
      assert.equal(await page.eval(notice), "");
      await fill("#displayName", "Profile fixture");
      assert.equal(await page.eval(notice), "");
      await fill("#username", "-invalid");
      await page.waitFor(`${notice}.length > 0`, "URL notice");
      await page.pressKey("Enter");
      await page.waitFor('Boolean(document.querySelector("#usernameError"))', "username error");
      await page.assertActiveElement("#username", "invalid username");
      assert.match(
        await page.eval<string>('document.querySelector("#usernameError").textContent'),
        /start and end/i,
      );
      await fill("#username", previous.username);
      await page.waitFor(`${notice} === ""`, "reverted username");
      await fill("#displayName", previous.displayName);
      await page.waitFor(`${save}.getAttribute("aria-disabled") === "true"`, "reverted form");
      await fill("#username", alternate);
      await page.waitFor(`${notice} === "Your profile URL will also change."`, "rename notice");
      await page.pressKey("Enter");
      await page.waitFor(
        `${notice} === "" && ${save}.getAttribute("aria-disabled") === "true"`,
        "successful rename clears notice and draft",
      );
      assert.equal(await page.eval('document.querySelector("#username").value'), alternate);

      for (const [tab, button] of [
        ["likes", 2],
        ["tunes", 1],
        ["profile", 3],
      ] as const) {
        await page.eval(`document.querySelector(".stabs button:nth-child(${button})").focus()`);
        await page.pressKey("Enter");
        await page.waitFor(
          `location.search === "?tab=${tab}" && document.querySelector(".stabs button:nth-child(${button})").getAttribute("aria-pressed") === "true"`,
          `selected ${tab} tab`,
        );
        await page.assertActiveElement("main#body", `focus after switching to ${tab}`);
      }
      assert.equal(await page.eval('document.querySelector("#username").value'), alternate);
    });
  } finally {
    const current = await withAuth(() => api.users.me(), cookieHeader);
    if (current?.username === alternate) {
      await withAuth(
        () => api.users.updateProfile(accountId, { username: previous.username }),
        cookieHeader,
      );
    }
  }
});

async function openTunePage(page: CdpPage, tuneId: string) {
  await page.setTouchEmulation(false);
  await page.setViewport(1280, 800);
  await page.goto(new URL(`/watch?v=${encodeURIComponent(tuneId)}`, baseUrl).href);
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

test("dock error follows enlarged controls without a window resize", async () => {
  await withBrowserPage(async (page) => {
    await page.setViewport(320, 300, true);
    await page.goto(baseUrl);
    await page.send("Network.setBlockedURLs", { urls: ["*file-bucket*"] });
    await page.eval('document.querySelector(".coverPlay").click()');
    await page.waitFor('Boolean(document.querySelector(".dock [role=alert]"))', "preview error");
    await page.raf(3);
    await page.eval(`(() => {
      const dock = document.querySelector(".dock");
      dock.style.fontSize = "24px";
      for (const text of dock.querySelectorAll(".miniId > *")) text.style.fontSize = "24px";
    })()`);
    await page.raf(4);
    assert.ok(
      await page.eval(`(() => {
      const error = document.querySelector(".dock [role=alert]");
      const box = error.getBoundingClientRect();
      const line = parseFloat(getComputedStyle(error).lineHeight);
      return line > 30 && Math.min(innerHeight, box.bottom) - box.top >= line - 0.5;
    })()`),
    );
  });
});

test("Tab reveals a partially visible dock error without moving the page", async () => {
  await withBrowserPage(async (page) => {
    await page.setViewport(316, 176, true);
    await page.goto(baseUrl);
    await page.send("Network.setBlockedURLs", { urls: ["*file-bucket*"] });
    await page.eval('document.querySelector(".coverPlay").click()');
    await page.waitFor('Boolean(document.querySelector(".dock [role=alert]"))', "preview error");
    await page.eval(`(() => {
      document.querySelector(".dock [role=alert]").textContent = "Playback error. ".repeat(20);
      document.querySelector(".dock > .line > button:last-child").focus({ preventScroll: true });
    })()`);
    await page.raf(3);
    const position = await page.eval("scrollY");
    await page.pressKey("Tab");
    await page.raf(3);
    await page.assertActiveElement(".dock [role=alert]:focus-visible", "focused error");
    assert.ok(
      await page.eval("document.activeElement.getBoundingClientRect().bottom <= innerHeight + 0.5"),
    );
    assert.equal(await page.eval("scrollY"), position);
    await page.pressKey("Tab", { shift: true });
    await page.raf(3);
    await page.assertActiveElement(".dock > .line > button:last-child", "close player");
    assert.equal(await page.eval("scrollY"), position);
    await page.pressKey("Tab");
    await page.raf(3);
    const close = 'document.querySelector(".dock > .line > button:last-child")';
    const box = await page.eval<DOMRect>(`${close}.getBoundingClientRect().toJSON()`);
    const point = { x: box.left + box.width / 2, y: box.top + 2, button: "left", clickCount: 1 };
    await page.send("Input.dispatchMouseEvent", { type: "mousePressed", ...point });
    await page.raf(2);
    assert.ok(
      await page.eval(`${close}.contains(document.elementFromPoint(${point.x}, ${point.y}))`),
    );
    await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point });
    await page.waitFor('!document.querySelector(".dock")', "player closed");
  });
});

test("a tall dock leaves a readable and scrollable error below the controls", async () => {
  await ensureBrowserSession();
  const browser = await CdpBrowser.launch({ minimumFontSize: 24 });
  try {
    const page = await browser.openPage(320, 300);
    await page.setViewport(320, 300, true);
    await page.goto(baseUrl);
    await page.send("Network.setBlockedURLs", { urls: ["*file-bucket*"] });
    await page.eval('document.querySelector(".coverPlay").click()');
    await page.waitFor('Boolean(document.querySelector(".dock [role=alert]"))', "preview error");
    for (const open of [false, true]) {
      if (open) {
        await page.eval('document.querySelector(".smSearch").click()');
        await page.waitFor('Boolean(document.querySelector(".search input:focus"))', "search open");
      }
      for (const height of [300, 220]) {
        await page.setViewport(320, height, true);
        await page.eval(
          `scrollTo(0, ${height === 220 ? "document.documentElement.scrollHeight" : "0"})`,
        );
        await page.raf(3);
        if (open) {
          await page.assertActiveElement(".search input", "search stays focused");
          assert.ok(
            await page.eval(`(() => {
              const box = document.activeElement.getBoundingClientRect();
              return document.elementFromPoint(box.left + box.width / 2, box.bottom - 1) === document.activeElement;
            })()`),
          );
        }
        const result = await page.eval<boolean[]>(`(() => {
          const alert = document.querySelector(".dock [role=alert]");
          const row = document.querySelector(".dock > .line").getBoundingClientRect();
          const box = alert.getBoundingClientRect();
          const style = getComputedStyle(alert);
          const probe = document.createElement("span");
          probe.style.cssText = "position:fixed;height:1lh";
          alert.append(probe);
          const line = probe.getBoundingClientRect().height;
          probe.remove();
          const visible = Math.min(innerHeight, box.bottom) - Math.max(row.bottom, box.top);
          alert.scrollTop = alert.scrollHeight;
          const reached = alert.scrollTop > 0 && alert.scrollHeight - alert.scrollTop <= alert.clientHeight + 1;
          alert.scrollTop = 0;
          return [row.top >= 0, row.bottom <= box.top, line >= 24,
            visible + 0.5 >= line + parseFloat(style.paddingBlockStart), reached,
            document.elementFromPoint(box.left + 10, box.bottom - 2) === alert];
        })()`);
        assert.ok(result.every(Boolean), JSON.stringify({ open, height, result }));
      }
      await page.eval("scrollTo(0, 0)");
    }
  } finally {
    await browser.close();
  }
});

test("dock clearance includes the resized controls and wrapped playback error before paint", async () => {
  await withBrowserPage(async (page) => {
    await page.setViewport(760, 237);
    await page.goto(new URL("/", baseUrl).href);
    await page.send("Network.enable");
    await page.send("Network.setBlockedURLs", { urls: ["*file-bucket*"] });
    await page.eval('document.querySelector(".coverPlay").click()');
    await page.waitFor('Boolean(document.querySelector(".dock [role=alert]"))', "preview error");
    await page.eval(
      `document.querySelector(".dock [role=alert]").textContent = "Synthetic playback error. ".repeat(40)`,
    );
    await page.raf();
    for (const width of [759, 760]) {
      await page.eval(`(() => {
        const dock = document.querySelector(".dock");
        window.dockResize = new Promise(resolve => {
          const observer = new ResizeObserver(() => {
            if (innerWidth !== ${width}) return;
            observer.disconnect();
            const { height, bottom } = dock.getBoundingClientRect();
            const toast = document.querySelector("#toast").getBoundingClientRect();
            const alert = dock.querySelector("[role=alert]");
            resolve([height, bottom, innerHeight - toast.bottom, alert.clientHeight, alert.scrollHeight]);
          });
          observer.observe(dock);
        });
      })()`);
      await page.setViewport(width, 237);
      const [initial, bottom, clearance, visible, total] = await page.eval<number[]>(
        "Promise.race([window.dockResize, new Promise((_, reject) => setTimeout(() => reject(Error('Dock resize timeout')), 3000))])",
      );
      await page.raf();
      assert.equal(Math.round(bottom), 237);
      assert.equal(clearance, Math.max(110, initial + 14));
      assert.ok(visible >= 21 && visible < total);
      assert.equal(
        await page.eval('document.querySelector(".dock").getBoundingClientRect().height'),
        initial,
      );
    }
    await page.setViewport(759, 500);
    await page.raf(2);
    assert.deepEqual(
      await page.eval(`(() => {
        scrollTo(0, document.documentElement.scrollHeight);
        const dock = document.querySelector(".dock").getBoundingClientRect();
        const footer = document.querySelector(".feedAbout").getBoundingClientRect();
        return [dock.height > 150, dock.top - footer.bottom >= 13, Math.round(dock.bottom)];
      })()`),
      [true, true, 500],
    );
    await page.eval('document.querySelector(".dock > .line > button:last-child").click()');
    await page.raf();
    assert.equal(
      await page.eval(
        'innerHeight - document.querySelector("#toast").getBoundingClientRect().bottom',
      ),
      110,
    );
  });
});

test("a restored search link stays visible after reflow without following manual scroll", async () => {
  await withBrowserPage(async (page, tuneId) => {
    await page.goto(new URL("/?q=Regression", baseUrl).href);
    const link = `.song[data-tune-id="${tuneId}"] a.name`;
    const target = `document.querySelector('${link}')`;
    await page.waitFor(`Boolean(${target})`, "search result");
    await page.eval(`${target}.focus()`);
    await page.pressKey("Enter");
    await page.waitFor('Boolean(document.querySelector(".transport"))', "opened tune");
    await page.eval("history.back()");
    await page.waitFor(`document.activeElement === ${target}`, "restored search link");
    await page.setViewport(316, 191);
    await page.raf(3);
    assert.ok(
      await page.eval(`(() => {
        const box = ${target}.getBoundingClientRect();
        return document.activeElement === ${target} &&
          box.top >= document.querySelector(".top").getBoundingClientRect().bottom &&
          box.bottom <= innerHeight;
      })()`),
    );
    await page.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: 150,
      y: 120,
      deltaX: 0,
      deltaY: -3000,
    });
    await page.waitFor("scrollY === 0", "wheel away from the restored link");
    await page.raf(3);
    await page.setViewport(316, 200);
    await page.raf(3);
    assert.equal(await page.eval("scrollY"), 0);
    const { browser } = await ensureBrowserSession();
    const other = await browser.openPage();
    try {
      await other.send("Page.bringToFront");
      await page.waitFor("!document.hasFocus()", "switched tabs");
      await page.send("Page.bringToFront");
      await page.waitFor("document.hasFocus()", "returned to search");
      await page.raf(3);
      await page.assertActiveElement(link, "same search link after tab switch");
      assert.equal(await page.eval("scrollY"), 0);
    } finally {
      await other.close();
    }
  });
});

test("returning to a tab with a dock error preserves manual scroll until keyboard navigation", async () => {
  await withBrowserPage(async (page) => {
    await page.setViewport(316, 360);
    await page.goto(baseUrl);
    await page.send("Network.setBlockedURLs", { urls: ["*file-bucket*"] });
    await page.eval('document.querySelector(".coverPlay").click()');
    await page.waitFor('Boolean(document.querySelector(".dock [role=alert]"))', "preview error");
    await page.eval(`(() => {
      document.querySelector(".dock [role=alert]").textContent = "Synthetic playback error. ".repeat(40);
      document.querySelector(".feedAbout a:last-child").focus({ preventScroll: true });
    })()`);
    await page.raf(2);
    const checkLink = async (href: string) => {
      await page.raf(2);
      await page.assertActiveElement(`.feedAbout a[href="${href}"]`, "footer link");
      assert.ok(
        await page.eval(`(() => {
        const box = document.activeElement.getBoundingClientRect();
        return box.top >= document.querySelector(".top").getBoundingClientRect().bottom &&
          box.bottom <= document.querySelector(".dock").getBoundingClientRect().top;
      })()`),
      );
    };
    await page.pressKey("Tab", { shift: true });
    await checkLink("/terms");
    await page.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: 150,
      y: 90,
      deltaX: 0,
      deltaY: -30000,
    });
    await page.waitFor(
      "scrollY === 0 && document.activeElement.getBoundingClientRect().top >= innerHeight",
      "wheel away from footer",
    );
    const { browser } = await ensureBrowserSession();
    const other = await browser.openPage();
    try {
      await other.send("Page.bringToFront");
      await page.waitFor("!document.hasFocus()", "switched tabs");
      await page.send("Page.bringToFront");
      await page.waitFor("document.hasFocus()", "returned to feed");
      await page.raf(3);
      await page.assertActiveElement('.feedAbout a[href="/terms"]', "same link after tab switch");
      assert.equal(await page.eval("scrollY"), 0);
      await page.pressKey("Tab");
      await checkLink("/privacy");
    } finally {
      await other.close();
    }
  });
});

async function openFeedWithDock(page: CdpPage) {
  await page.goto(new URL("/", baseUrl).href);
  await page.eval('document.querySelector(".coverPlay").focus()');
  await page.pressKey("Enter");
  await page.waitFor('Boolean(document.querySelector(".dock .seek input:enabled"))', "dock ready");
  await page.setViewport(316, 191);
  await page.raf(3);
}

test("pressing a title just above the dock keeps it under the pointer until activation", async () => {
  await withBrowserPage(async (page) => {
    await openFeedWithDock(page);
    const { x, y, href, before } = await page.eval<{
      x: number;
      y: number;
      href: string;
      before: number;
    }>(`(() => {
      const link = document.querySelector(".song a.name");
      const dock = document.querySelector(".dock").getBoundingClientRect();
      scrollBy(0, link.getBoundingClientRect().top - dock.top + 6);
      const box = link.getBoundingClientRect();
      const x = box.left + box.width / 2, y = dock.top - 3;
      if (!link.contains(document.elementFromPoint(x, y))) throw Error("Missing title hit");
      return { x, y, href: link.href, before: scrollY };
    })()`);
    const point = { x, y, button: "left", clickCount: 1 };
    await page.send("Input.dispatchMouseEvent", { type: "mousePressed", ...point });
    await page.raf(3);
    const held = await page.eval("scrollY");
    await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point });
    assert.equal(held, before);
    await page.waitFor(`location.href === ${JSON.stringify(href)}`, "clicked title");
  });
});

test("reverse tab through the header keeps the feed still with a dock", async () => {
  await withBrowserPage(async (page) => {
    await openFeedWithDock(page);
    await page.eval('document.querySelector(".sort button").focus()');
    for (
      let i = 0;
      i < 20 && !(await page.eval('document.activeElement.closest(".top") !== null'));
      i++
    )
      await page.pressKey("Tab", { shift: true });
    await page.assertActiveElement(".top .user", "last header control");
    await page.raf(2);
    const top = await page.eval("scrollY");
    for (const selector of [
      ".top a[href='/upload']",
      ".top .smSearch",
      ".top .gotoStudio",
      ".top .logo",
    ]) {
      await page.pressKey("Tab", { shift: true });
      await page.raf(2);
      await page.assertActiveElement(selector, "previous header control");
      assert.equal(await page.eval("scrollY"), top);
    }
  });
});

test("reverse tab keeps the edited title below the sticky dialog heading", async () => {
  await withBrowserPage(async (page, tuneId) => {
    await openTunePage(page, tuneId);
    await page.eval('document.querySelector(".ownerActions .minor").click()');
    await page.waitFor('Boolean(document.querySelector("dialog[open] #titleField"))', "title");
    await page.eval('document.querySelector("#titleField").select()');
    await page.insertText("Retained title");
    await page.setViewport(316, 191);
    await page.raf(2);
    await page.pressKey("Tab");
    await page.assertActiveElement("dialog[open] textarea", "description");
    await page.pressKey("Tab", { shift: true });
    await page.raf(2);
    await page.assertActiveElement("#titleField", "edited title");
    assert.deepEqual(
      await page.eval(`(() => {
        const field = document.activeElement;
        const bounds = field.getBoundingClientRect();
        const head = document.querySelector("dialog[open] .dialogHead").getBoundingClientRect();
        return [field.value, bounds.top >= head.bottom, bounds.bottom <= innerHeight];
      })()`),
      ["Retained title", true, true],
    );
  });
});

test("home card titles keep one line and their full link names", async () => {
  const { accountId, cookieHeader } = await ensureBrowserSession();
  const query = "CardFit";
  const titles = [query, query + " A long synthetic title for a narrow card 長い曲名の表示確認"];
  const ids: string[] = [];
  try {
    for (const title of titles) {
      const tune = await createTestTune(accountId, cookieHeader, title, "published");
      ids.push(tune.id);
    }
    await withBrowserPage(async (page) => {
      await page.goto(new URL("/?q=" + query, baseUrl).href);
      await page.eval("document.fonts.ready.then(() => true)");
      for (const width of [320, 324, 1280]) {
        await page.setViewport(width, 800);
        const links = await page.eval<
          { text: string; label: string; height: number; overflow: boolean; ellipsis: string }[]
        >(`Array.from(document.querySelectorAll(".feed .song a.name"), link => ({
          text: link.textContent,
          label: link.getAttribute("aria-label"),
          height: link.getBoundingClientRect().height,
          overflow: link.scrollWidth > link.clientWidth,
          ellipsis: getComputedStyle(link).textOverflow,
        }))`);
        for (const title of titles) {
          const link = links.find((item) => item.text === title);
          assert.ok(link, `missing full title at ${width}px`);
          assert.equal(link.label, title);
          assert.equal(link.height, 24);
          assert.equal(link.overflow, title !== query);
          assert.equal(link.ellipsis, "ellipsis");
        }
      }
    });
  } finally {
    await Promise.all(
      ids.map((id) => withAuth(() => api.tunes.remove(accountId, id), cookieHeader)),
    );
  }
});

test("card play preserves the list position and a growing dock reveals the pager", async () => {
  const { accountId, cookieHeader } = await ensureBrowserSession();
  const title = "Dock Pager Regression";
  const ids: string[] = [];
  try {
    for (let i = 0; i < 25; i++) {
      const tune = await createTestTune(accountId, cookieHeader, title + " " + i, "published");
      ids.push(tune.id);
    }
    await withBrowserPage(async (page) => {
      await page.setViewport(760, 500);
      await page.goto(new URL("/?q=" + encodeURIComponent(title), baseUrl).href);
      await page.waitFor('Boolean(document.querySelector(".pageControls button"))', "feed pager");
      await page.eval("document.fonts.ready.then(() => true)");
      const pager = 'document.querySelector(".pageControls button")';
      const dock = 'document.querySelector(".dock")';
      const checkMount = async () => {
        await page.raf(2);
        const [x, y, position, top] = await page.eval<number[]>(`(() => {
          for (const button of document.querySelectorAll(".coverPlay")) {
            const b = button.getBoundingClientRect();
            const x = b.left + b.width / 2, y = b.top + b.height / 2;
            if (y < innerHeight - 100 && button.contains(document.elementFromPoint(x, y))) {
              window.pressedPlay = button;
              return [x, y, scrollY, b.top];
            }
          }
          throw Error("No visible card play button above the dock");
        })()`);
        await page.clickAt(x, y);
        await page.waitFor(
          `Boolean(${dock}?.querySelector(".seek input:enabled"))`,
          "playback ready",
        );
        await page.raf(2);
        assert.deepEqual(
          await page.eval(`[scrollY, window.pressedPlay.getBoundingClientRect().top,
            window.pressedPlay.contains(document.elementFromPoint(${x}, ${y}))]`),
          [position, top, true],
        );
        assert.equal(await page.eval(`${dock}.getBoundingClientRect().bottom`), 500);
        return position;
      };

      await page.eval("scrollTo(0, 720)");
      const middle = await checkMount();
      assert.equal(middle, 720);
      await page.eval(`${dock}.querySelector("button").focus({ preventScroll: true })`);
      for (const selector of [".miniId .name", ".dockSeek input", ".volBtn"]) {
        await page.pressKey("Tab");
        await page.raf(2);
        await page.assertActiveElement(".dock " + selector, "next dock control");
        assert.equal(await page.eval("scrollY"), middle);
      }
      await page.setViewport(759, 500);
      await page.raf(2);
      assert.equal(await page.eval("scrollY"), middle);

      await page.eval(`${dock}.querySelector(".line > button:last-child").click()`);
      await page.waitFor(`!${dock}`, "dock closed");
      await page.setViewport(760, 500);
      await page.raf(2);
      await page.eval(`scrollBy(0, ${pager}.getBoundingClientRect().bottom - innerHeight + 4)`);
      assert.ok(
        Math.abs(
          (await page.eval<number>(`innerHeight - ${pager}.getBoundingClientRect().bottom`)) - 4,
        ) <= 1,
      );
      const mountPosition = await checkMount();

      await page.eval(
        `scrollBy(0, ${pager}.getBoundingClientRect().bottom - ${dock}.getBoundingClientRect().top + 4)`,
      );
      await page.raf(2);
      assert.ok((await page.eval<number>("scrollY")) > mountPosition);
      assert.ok(
        await page.eval(
          `${pager}.getBoundingClientRect().bottom <= ${dock}.getBoundingClientRect().top`,
        ),
      );
      const widePosition = await page.eval<number>("scrollY");
      await page.eval(`${pager}.focus({ preventScroll: true })`);
      await page.setViewport(759, 500);
      await page.raf(2);
      assert.ok((await page.eval<number>("scrollY")) > widePosition);
      assert.deepEqual(
        await page.eval(`(() => {
        const button = ${pager};
        const { left, top, right, bottom, width, height } = button.getBoundingClientRect();
        const x = left + width / 2, y = top + height / 2;
        const points = [
          [x, y], [left + 1, y], [right - 1, y], [x, top + 1], [x, bottom - 1],
          [left + 8, top + 2], [right - 8, top + 2],
          [left + 8, bottom - 2], [right - 8, bottom - 2],
        ];
        return [
          document.activeElement === button,
          bottom <= ${dock}.getBoundingClientRect().top,
          ...points.map(([x, y]) => button.contains(document.elementFromPoint(x, y))),
        ];
      })()`),
        Array(11).fill(true),
      );
      await page.setViewport(316, 191);
      await page.raf(2);
      await page.eval("scrollTo(0, document.documentElement.scrollHeight)");
      await page.pressKey("Tab");
      await page.assertActiveElement('.feedAbout a[href="/terms"]', "terms after pager");
      // ヘッダー56px、操作44px、上下の輪郭11px、再生欄110pxが収まる境界。
      for (const height of [191, 220, 221, 222]) {
        await page.setViewport(316, height);
        await page.raf(3);
        assert.deepEqual(
          await page.eval(`(() => {
            const header = document.querySelector(".top").getBoundingClientRect();
            const link = document.activeElement.getBoundingClientRect();
            const dock = document.querySelector(".dock").getBoundingClientRect();
            const style = getComputedStyle(document.activeElement);
            const ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
            return [header.bottom > 0, link.top - ring >= header.bottom - 1,
              link.bottom + ring <= dock.top + 1];
          })()`),
          [height >= 221, true, true],
        );
      }
    });
  } finally {
    await Promise.all(
      ids.map((id) => withAuth(() => api.tunes.remove(accountId, id), cookieHeader)),
    );
  }
});

for (const moveFocus of [false, true]) {
  test(`watch media retry ${moveFocus ? "respects moved focus" : "hands off to offscreen Play"}`, async () => {
    await withBrowserPage(async (page, tuneId) => {
      let requests = 0;
      const repeatFailure = Promise.withResolvers<void>();
      const recover = Promise.withResolvers<void>();
      const retry = ".mixbar .mediaFailure button";
      const alert = "document.querySelector('.mixbar .mediaFailure [role=\"alert\"]')";
      const stopListening = page.onEvent((method, { requestId, request }) => {
        if (method !== "Fetch.requestPaused") return;
        const { postData } = request as { postData?: string };
        const open = postData && JSON.parse(postData).method === "tunes.open";
        const attempt = open ? ++requests : 0;
        void (async () => {
          if (attempt === 2) await repeatFailure.promise;
          if (attempt === 3) await recover.promise;
          if (attempt === 1 || attempt === 2) {
            await page.send("Fetch.fulfillRequest", { requestId, responseCode: 503 });
          } else {
            await page.send("Fetch.continueRequest", { requestId });
          }
        })().catch(() => {});
      });
      try {
        await page.send("Fetch.enable", { patterns: [{ urlPattern: "*/cdk-blocks/api/tunes*" }] });
        await page.setViewport(1024, 430);
        await page.goto(new URL("/watch?v=" + tuneId, baseUrl).href);
        const button = `document.querySelector(${JSON.stringify(retry)})`;
        await page.waitFor(`Boolean(${button})`, "inline media retry");
        const message = await page.eval(`${alert}.textContent`);
        assert.ok(message);
        await page.eval(`${button}.focus()`);
        await page.pressKey("Enter");
        await page.waitFor(
          `${button}?.matches('[aria-disabled="true"]:focus')`,
          "pending Retry focus",
        );
        assert.equal(await page.eval(`${alert}.textContent`), "");
        repeatFailure.resolve();
        await page.waitFor(
          `${button}?.matches('[aria-disabled="false"]:focus')`,
          "failed Retry focus",
        );
        assert.equal(await page.eval(`${alert}.textContent`), message);
        await page.keyDown("Enter");
        try {
          await page.waitFor(
            `${button}?.matches('[aria-disabled="true"]:focus')`,
            "second pending Retry",
          );
          if (moveFocus) {
            await page.pressKey("Tab");
            await page.eval("void (window.retryExitFocus = document.activeElement)");
            assert.equal(await page.eval(`document.activeElement === ${button}`), false);
            assert.equal(await page.eval("document.activeElement === document.body"), false);
          } else {
            await page.eval(
              'scrollBy(0, document.querySelector(".centerplay").getBoundingClientRect().bottom + 16)',
            );
            assert.ok(
              await page.eval(
                'document.querySelector(".centerplay").getBoundingClientRect().bottom < 0',
              ),
            );
          }
          const scroll = await page.eval("scrollY");
          recover.resolve();
          await page.waitFor(
            `Boolean(document.querySelector(".centerplay:enabled") && !${button})`,
            "media restored",
          );
          if (moveFocus) {
            assert.equal(await page.eval("document.activeElement === window.retryExitFocus"), true);
          } else {
            assert.equal(await page.eval('document.activeElement.matches(".centerplay")'), true);
            await page.keyDown("Enter", { repeat: true });
            await page.raf(2);
          }
          assert.equal(await page.eval("scrollY"), scroll);
          assert.equal(await page.eval('Boolean(document.querySelector(".centerplay.on"))'), false);
          assert.equal(
            await page.eval('document.querySelector(".centerplay").getAttribute("aria-busy")'),
            "false",
          );
          assert.equal(requests, 3);
        } finally {
          await page.keyUp("Enter");
        }
      } finally {
        repeatFailure.resolve();
        recover.resolve();
        stopListening();
        await page.send("Fetch.disable");
      }
    });
  });
}

test("watch keeps drafts private and switches tune state across related links and history", async () => {
  const { accountId, cookieHeader } = await ensureBrowserSession();
  const title = "Second E2E Tune";
  const { id } = await createTestTune(accountId, cookieHeader, title, "draft");
  const url = new URL("/watch?v=" + id, baseUrl);
  try {
    const anonymous = await fetch(url);
    assert.equal(anonymous.status, 404);
    await anonymous.body?.cancel();
    const draft = await fetch(url, { headers: { cookie: cookieHeader } });
    assert.equal(draft.status, 200);
    const html = await draft.text();
    assert.ok(!html.includes(title));
    assert.doesNotMatch(html, /rel="canonical"|property="og:/);
    assert.match(html, /name="robots" content="noindex, nofollow"/);

    await withAuth(() => api.tunes.update(accountId, { id, status: "published" }), cookieHeader);
    await withAuth(() => api.tunes.setLike(accountId, { tuneId: id, liked: true }), cookieHeader);
    for (const path of ["/tunes/" + id, "/watch?v=" + id + "&v=" + id]) {
      const res = await fetch(new URL(path, baseUrl), { redirect: "manual" });
      assert.equal(res.status, 404);
      await res.body?.cancel();
    }
    await withBrowserPage(async (page, firstId) => {
      async function checkTune(expected: string, liked: boolean) {
        const href = "/watch?v=" + expected;
        const canonical = "https://chiptu.be" + href;
        await page.waitFor(
          `location.pathname + location.search === "${href}" &&
           document.querySelector("main h1")?.textContent === ${JSON.stringify(expected === id ? title : "E2E Regression Tune")} &&
           document.querySelector(".ownerActions") &&
           document.querySelector(".channels .m") &&
           document.querySelector('link[rel="canonical"]')?.href === "${canonical}" &&
           document.querySelector('meta[property="og:url"]')?.content === "${canonical}"`,
          "current watch page and metadata",
        );
        assert.equal(
          await page.eval(`document.querySelector(".interact .heart").ariaPressed`),
          String(liked),
        );
        assert.equal(
          await page.eval(`document.querySelector(".channels .m").ariaPressed`),
          "false",
        );
        assert.equal(
          await page.eval(`document.querySelector(".interact a").getAttribute("href")`),
          "/studio?v=" + expected,
        );
        assert.equal(await page.eval(`Boolean(document.querySelector(".dock"))`), false);
      }
      await openTunePage(page, firstId);
      await checkTune(firstId, false);
      await page.eval(`document.querySelector(".channels .m").click()`);
      await page.waitFor(
        `document.querySelector(".channels .m").ariaPressed === "true"`,
        "first tune muted",
      );
      const searchText = () => page.eval<string>(`document.querySelector(".search input").value`);
      await page.eval(`document.querySelector(".search input").focus()`);
      await page.insertText("unsent");
      await page.eval(`document.querySelector('.top a[href="/upload"]').click()`);
      await page.waitFor(
        `location.pathname === "/upload" && !!document.querySelector("dialog[open]")`,
        "upload overlay",
      );
      await page.waitFor(
        `document.title === "Upload MIDI | ChipTube" &&
         document.querySelector('meta[name="robots"]')?.content.includes("noindex") &&
         !document.querySelector('link[rel="canonical"], meta[property="og:url"]')`,
        "upload overlay metadata",
      );
      assert.equal(await searchText(), "unsent");
      await page.pressKey("Escape");
      await page.waitFor(
        `location.pathname === "/watch" && !document.querySelector("dialog[open]")`,
        "upload dismissed",
      );
      assert.equal(await searchText(), "unsent");
      await page.eval(`document.querySelector('.related .name[href="/watch?v=${id}"]').click()`);
      await checkTune(id, true);
      assert.equal(await searchText(), "");
      await page.setViewport(375, 740);
      await page.eval(`document.querySelector(".smSearch").click()`);
      await page.waitFor(`!!document.querySelector(".top.searching")`, "narrow search open");
      await page.eval("history.back()");
      await checkTune(firstId, false);
      assert.equal(await page.eval(`!!document.querySelector(".top.searching")`), false);
      await page.eval(`document.querySelector(".user").click()`);
      await page.eval(
        `[...document.querySelectorAll("#accountPanel .menu button")].find(b => /Preview a MIDI file|手元のMIDIを試聴/.test(b.textContent)).click()`,
      );
      await page.waitFor(
        `!!document.querySelector("dialog[open] input[type=file]")`,
        "local preview",
      );
      await page.eval("history.forward()");
      await checkTune(id, true);
      assert.equal(await page.eval(`!!document.querySelector("dialog[open]")`), false);
    });
  } finally {
    await withAuth(() => api.tunes.remove(accountId, id), cookieHeader);
  }
});

test("regression: site header fits before hydration with safe insets and enlarged text", async () => {
  const browser = await CdpBrowser.launch();
  try {
    const page = await browser.openPage(320, 568);
    await page.send("Network.setBlockedURLs", { urls: ["*/_next/static/*.js*"] });
    await page.goto(new URL("/", baseUrl).href);
    // 一覧の件数やOSの設定でスクロールバーの占有幅が変わると、同じ画面幅でもロゴの段階が変わる。
    await page.eval(`(() => {
      const style = document.createElement("style");
      style.textContent = "html { overflow-y: scroll } html::-webkit-scrollbar { width: var(--test-gutter) }";
      document.head.append(style);
    })()`);
    for (const [width, rootSize, logoSize, left = 0, right = 0, gutter = 0] of [
      [320, 16, 0],
      [332, 16, 0],
      [333, 16, 16],
      [367, 16, 16],
      [368, 16, 18],
      [375, 16, 18],
      [375, 16, 0, 40, 40],
      [333, 16, 0, 0, 0, 15],
      [354, 16, 0, 0, 0, 15],
      [355, 16, 16, 0, 0, 15],
      [382, 16, 16, 0, 0, 15],
      [383, 16, 18, 0, 0, 15],
      [759, 32, 36],
      [760, 32, 42],
      [761, 32, 42],
      [760, 32, 32, 56, 48],
      [760, 32, 0, 80, 80],
      [760, 32, 32, 0, 0, 15],
      [762, 32, 42, 0, 0, 15],
      [760, 32, 32, 56, 48, 15],
      [760, 32, 0, 80, 80, 15],
    ]) {
      await page.setViewport(width, 568);
      const layout = await page.eval<{
        name: string;
        gutter: number;
        wordmark: number;
        wordmarkFits: boolean;
        studioSize: number;
        contentLeft: number;
        contentRight: number;
        inputWidth: number;
        controls: { left: number; right: number; width: number; height: number }[];
      }>(`(() => {
        const frame = document.querySelector(".top > .frame");
        frame.style.setProperty("--site-left", "${left}px");
        frame.style.setProperty("--site-right", "${right}px");
        document.documentElement.style.setProperty("--test-gutter", "${gutter}px");
        document.documentElement.style.fontSize = "${rootSize}px";
        const logo = frame.querySelector(".logo");
        const studio = frame.querySelector(".gotoStudio");
        const search = frame.querySelector("${width < 760 ? ".smSearch" : ".search"}");
        const wordmark = logo.querySelector(".logoWordmark");
        const wordmarkBox = wordmark.getBoundingClientRect();
        const ink = wordmark.getBBox();
        const inkRight = wordmarkBox.width
          ? new DOMPoint(ink.x + ink.width, 0).matrixTransform(wordmark.getScreenCTM()).x
          : 0;
        const style = getComputedStyle(frame);
        const box = frame.getBoundingClientRect();
        return {
          name: logo.getAttribute("aria-label"),
          gutter: innerWidth - document.documentElement.clientWidth,
          wordmark: wordmarkBox.height / 1.1,
          wordmarkFits: wordmark.querySelectorAll("path").length === 8 &&
            !wordmark.querySelector("text") &&
            (!wordmarkBox.width || inkRight <= wordmarkBox.right),
          studioSize: parseFloat(getComputedStyle(studio).fontSize),
          contentLeft: box.left + parseFloat(style.paddingLeft),
          contentRight: box.right - parseFloat(style.paddingRight),
          inputWidth: frame.querySelector(".search input").getBoundingClientRect().width,
          controls: [logo, studio, search, frame.querySelector(".end > .minor"), frame.querySelector(".user")]
            .map(control => control.getBoundingClientRect().toJSON()),
        };
      })()`);
      const context = `${width}px, root ${rootSize}px, insets ${left}/${right}px, gutter ${gutter}px`;
      assert.equal(layout.gutter, gutter, context);
      assert.equal(layout.name, "ChipTube", context);
      assert.ok(Math.abs(layout.wordmark - logoSize) < 0.02, context);
      assert.ok(layout.wordmarkFits, context);
      assert.equal(layout.studioSize, rootSize * 0.875, context);
      assert.ok(
        layout.contentLeft >= left && layout.contentRight <= width - gutter - right,
        context,
      );
      let previousRight = layout.contentLeft;
      for (const control of layout.controls) {
        assert.ok(control.width >= 44 && control.height >= 44, context);
        assert.ok(control.left >= previousRight - 0.05, context);
        previousRight = control.right;
      }
      assert.ok(previousRight <= layout.contentRight + 0.05, context);
      const [, studio, search] = layout.controls;
      assert.ok(search.left - studio.right >= 6, context);
      if (width >= 760) {
        assert.ok(search.width >= 130, context);
        assert.ok(layout.inputWidth >= 42, context);
      }
    }
  } finally {
    await browser.close();
  }
});

test("regression: header controls fit before hydration with a browser minimum font size", async () => {
  for (const minimumFontSize of [20, 24]) {
    const browser = await CdpBrowser.launch({ minimumFontSize });
    try {
      const page = await browser.openPage(375, 740);
      await page.setTouchEmulation(true);
      await page.send("Network.setBlockedURLs", { urls: ["*/_next/static/*.js*"] });
      await page.goto(baseUrl);
      await page.eval("document.fonts.ready.then(() => true)");
      let wordmarkVisible = false;
      for (const width of [340, 367, 368, 375, 480]) {
        await page.setViewport(width, 740, true);
        const layout = await page.eval<{
          fits: boolean;
          hits: boolean;
          wordmark: boolean;
        }>(`(() => {
          const selectors = [".logo", ".gotoStudio", ".smSearch", ".end > .minor", ".user"];
          const controls = selectors.map(s => document.querySelector(".top " + s));
          const boxes = controls.map(control => control.getBoundingClientRect());
          return {
            fits: boxes.every((box, i) =>
              box.left >= (i ? boxes[i - 1].right : 0) - 0.05 && box.right <= ${width}),
            hits: boxes.every((box, i) => box.width >= 44 && box.height >= 44 &&
              controls[i].contains(document.elementFromPoint(
                box.left + box.width / 2, box.top + box.height / 2))),
            wordmark: !!controls[0].querySelector(".logoWordmark").getClientRects().length,
          };
        })()`);
        const context = `${width}px, minimum ${minimumFontSize}px`;
        assert.ok(layout.fits && layout.hits, context);
        if (wordmarkVisible || width === 480) assert.ok(layout.wordmark, context);
        wordmarkVisible = layout.wordmark;
      }
    } finally {
      await browser.close();
    }
  }
});

test("regression: all interface fonts display fallback text while loading", async () => {
  const browser = await CdpBrowser.launch();
  try {
    const page = await browser.openPage(320, 568);
    await page.goto(new URL("/", baseUrl).href);
    const displays = await page.eval<Record<string, string[]>>(`(() => {
      const families = ["Inter", "IBM Plex Sans JP", "JetBrains Mono"];
      return Object.fromEntries(families.map(family => [
        family,
        [...new Set([...document.fonts]
          .filter(face => face.family.replaceAll('"', "") === family)
          .map(face => face.display))],
      ]));
    })()`);
    assert.deepEqual(displays, {
      Inter: ["swap"],
      "IBM Plex Sans JP": ["swap"],
      "JetBrains Mono": ["swap"],
    });
  } finally {
    await browser.close();
  }
});

test("regression: search keeps first-paint edits and submits them after hydration", async () => {
  const browser = await CdpBrowser.launch();
  try {
    const cases: {
      path: string;
      initial: string;
      edit: string;
      query: string;
      activation?: string;
      earlyHref?: string;
      invalid?: boolean;
    }[] = [
      { path: "/", initial: "", edit: "Early #fresh", query: "Early #fresh" },
      { path: "/?q=Existing+%23selected", initial: "Existing", edit: "", query: "#selected" },
      ...["mouse", "touch", "keyboard", "held-enter", "outside"].map((activation) => ({
        path: "/?q=Existing",
        initial: "Existing",
        edit: "Early #fresh",
        query: "Early #fresh",
        activation,
      })),
      ...["/", "/privacy"].flatMap((path) =>
        [false, true].map((compact) => ({
          path: path === "/" ? "/?q=Existing+%23selected&sort=popular" : path,
          initial: path === "/" ? "Existing" : "",
          edit: "Early ＃FRESH",
          query: "",
          activation: compact ? "mouse" : undefined,
          earlyHref:
            path === "/" ? "/?sort=popular&q=Early+%23selected+%23fresh" : "/?q=Early+%23fresh",
        })),
      ),
      ...["/?q=Existing+%23selected&sort=popular", "/privacy"].flatMap((path) =>
        ["a".repeat(101), "#" + "a".repeat(33), "a".repeat(20_000)].map((edit) => ({
          path,
          initial: path === "/privacy" ? "" : "Existing",
          edit,
          query: "",
          activation: "mouse",
          invalid: true,
        })),
      ),
    ];
    for (const { path, initial, edit, query, activation, earlyHref, invalid } of cases) {
      const page = await browser.openPage(activation ? 375 : 1280, 800);
      const scripts = Promise.withResolvers<void>();
      const continued: Promise<unknown>[] = [];
      const stopListening = page.onEvent((method, { requestId }) => {
        if (method !== "Fetch.requestPaused") return;
        const request = scripts.promise.then(() =>
          page.send("Fetch.continueRequest", { requestId }),
        );
        void request.catch(() => {});
        continued.push(request);
      });
      try {
        if (activation === "touch") await page.setTouchEmulation(true);
        await page.send("Fetch.enable", {
          patterns: [{ urlPattern: "*/_next/*", resourceType: "Script" }],
        });
        const url = assertLocalBrowserUrl(new URL(path, baseUrl).href);
        await page.send("Page.navigate", { url: url.href });
        const field = 'document.querySelector(".search input")';
        const trigger = 'document.querySelector(".smSearch")';
        const target = activation ? trigger : field;
        const center = await page.waitFor<{ x: number; y: number }>(
          `(() => {
            const rect = ${target}?.getBoundingClientRect();
            return rect?.width && { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
          })()`,
          "visible server-rendered search control",
        );
        assert.equal(await page.eval(`${field}.value`), initial);
        if (activation === "held-enter") {
          await page.eval(`${trigger}.focus()`);
          await page.keyDown("Enter");
          scripts.resolve();
          await page.waitFor('document.readyState === "complete"', "search scripts loaded");
          await Promise.all(continued);
          await page.send("Fetch.disable");
          await page.keyDown("Enter", { repeat: true });
          await page.assertActiveElement(".smSearch", "held Enter keeps focus on trigger");
          await page.keyUp("Enter");
          await page.waitFor('!!document.querySelector(".top.searching")', "first Enter released");
          await page.assertActiveElement(".search input", "held Enter activates across hydration");
          assert.equal(await page.eval("location.search"), "?q=Existing");
          continue;
        }
        if (activation) {
          await page.eval(`document.addEventListener("click", event => {
            if (${trigger}.contains(event.target)) {
              performance.mark(event.isTrusted ? "trusted-search-click" : "synthetic-search-click");
            }
          }, true)`);
        }
        if (activation === "touch") await page.tapAt(center.x, center.y);
        else if (activation === "keyboard") {
          await page.eval(`${trigger}.focus()`);
          await page.pressKey(" ");
        } else await page.clickAt(center.x, center.y);
        if (activation) {
          await page.assertActiveElement(
            ".search input",
            `${activation} opens search before scripts`,
          );
          assert.equal(
            await page.eval('performance.getEntriesByName("trusted-search-click").length'),
            1,
          );
        } else await page.eval(`${field}.select()`);
        if (edit) await page.insertText(edit);
        else await page.pressKey("Backspace");
        assert.equal(await page.eval(`${field}.value`), edit);
        assert.ok(continued.length, "application scripts intercepted during the edit");
        assert.equal(await page.eval('!!document.querySelector(".top.searching")'), !!activation);

        if (earlyHref || invalid) {
          await page.eval(`document.querySelector(".search").addEventListener("submit", event => {
            if (event.isTrusted) performance.mark("trusted-early-submit");
          }, { once: true })`);
          await page.pressKey("Enter");
          assert.equal(
            await page.eval('performance.getEntriesByName("trusted-early-submit").length'),
            1,
          );
          assert.equal(await page.eval("location.href"), url.href);
          assert.equal(await page.eval(`${field}.value`), edit);
        }

        if (activation === "touch") {
          await page.pressKey("Escape");
          await page.assertActiveElement(".smSearch", "early Escape restores focus");
          assert.equal(await page.eval(`${field}.value`), initial);
          await page.tapAt(center.x, center.y);
          const back = await page.eval<{ x: number; y: number }>(`(() => {
            const { x, y, width, height } = document.querySelector(".searchBack").getBoundingClientRect();
            return { x: x + width / 2, y: y + height / 2 };
          })()`);
          await page.tapAt(back.x, back.y);
          await page.assertActiveElement(".smSearch", "early Back restores focus");
          assert.equal(await page.eval(`${field}.value`), initial);
          await page.tapAt(center.x, center.y);
          await page.insertText(edit);
        }
        if (activation === "outside") await page.eval('document.getElementById("body").focus()');

        scripts.resolve();
        await page.waitFor('document.readyState === "complete"', "search scripts loaded");
        await Promise.all(continued);
        await page.send("Fetch.disable");
        if (earlyHref) {
          await page.waitFor(
            `location.href === ${JSON.stringify(new URL(earlyHref, baseUrl).href)}`,
            "early search preserves filters and opens Home",
          );
          continue;
        }
        if (invalid) {
          await page.waitFor(
            `${field}.getAttribute("aria-invalid") === "true" &&
              Boolean(document.querySelector("#searchProblem").textContent)`,
            "early invalid search shows inline validation",
          );
          assert.equal(await page.eval("location.href"), url.href);
          assert.equal(await page.eval(`${field}.value`), edit);
          await page.assertActiveElement(".search input", "invalid search retains focus");
          continue;
        }
        await page.waitFor(
          'Boolean(document.documentElement.style.getPropertyValue("--header-height"))',
          "hydrated search has adopted the open state",
        );
        if (activation === "outside") {
          await page.assertActiveElement("#body", "hydration respects outside focus");
          assert.equal(await page.eval(`${field}.value`), edit);
          continue;
        }
        await page.assertActiveElement(".search input", "focus preserved through hydration");
        assert.equal(await page.eval(`${field}.value`), edit);
        if (activation && activation !== "touch") {
          assert.equal(
            await page.eval('performance.getEntriesByName("trusted-search-click").length'),
            1,
          );
          assert.equal(
            await page.eval('performance.getEntriesByName("synthetic-search-click").length'),
            0,
          );
        }
        await page.pressKey("Enter");
        await page.waitFor(
          `new URLSearchParams(location.search).get("q") === ${JSON.stringify(query)}`,
          "early edit submitted",
        );
      } finally {
        scripts.resolve();
        stopListening();
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
});

test("regression: held Enter opens narrow search on release without submitting", async () => {
  await withBrowserPage(async (page, tuneId) => {
    await openTunePage(page, tuneId);
    await page.setViewport(375, 740);
    await page.raf(2);
    await page.eval(`document.querySelector(".smSearch").focus()`);
    await page.keyDown("Enter");
    for (let i = 0; i < 5; i++) await page.keyDown("Enter", { repeat: true });
    await page.assertActiveElement(".smSearch", "search stays closed while Enter is held");
    await page.keyUp("Enter");
    await page.raf(2);
    await page.assertActiveElement(".search input", "search field receives focus on release");
    await page.insertText("e2e-search");
    await page.pressKey("Enter");
    await page.waitFor(
      `new URLSearchParams(location.search).get("q") === "e2e-search"`,
      "search submitted",
    );
  });
});

test("regression: compact Home search accepts touch in the lower field padding", async () => {
  await withBrowserPage(async (page) => {
    await page.setViewport(375, 900, true);
    await page.setTouchEmulation(true);
    await page.goto(baseUrl);
    await page.waitFor('document.readyState === "complete"', "Home loaded");
    await page.eval('document.querySelector(".smSearch").click()');
    await page.waitFor('!!document.querySelector(".top.searching")', "compact search open");
    for (const x of [187.5, 52, 323]) {
      await page.eval('document.querySelector(".search input").blur()');
      await page.raf(2);
      await page.tapAt(x, 48.5);
      await page.raf(2);
      await page.assertActiveElement(".search input", `touch at (${x}, 48.5) in the field padding`);
    }
    await page.insertText("edge");
    assert.equal(await page.eval('document.querySelector(".search input").value'), "edge");
    const enlarged = await page.eval<{ height: number; line: number; fits: boolean }>(`(() => {
      const field = document.querySelector(".search input");
      field.closest(".search").style.setProperty("--search-font-size", "40px");
      const box = field.getBoundingClientRect();
      const header = field.closest(".top").getBoundingClientRect();
      return {
        height: box.height,
        line: parseFloat(getComputedStyle(field).lineHeight),
        fits: box.top >= header.top && box.bottom <= header.bottom,
      };
    })()`);
    assert.ok(
      enlarged.line > 44 && enlarged.height >= enlarged.line && enlarged.fits,
      JSON.stringify(enlarged),
    );
  });
});

test("regression: enlarged compact search corners keep the query and adjacent actions", async () => {
  await withBrowserPage(async (page) => {
    await page.setViewport(375, 900, true);
    await page.setTouchEmulation(true);
    await page.goto(baseUrl);
    await page.waitFor('document.readyState === "complete"', "Home loaded");
    await page.eval(`(() => {
      const form = document.querySelector(".search");
      form.dataset.submits = "0";
      form.addEventListener("submit", () => {
        form.dataset.submits = String(Number(form.dataset.submits) + 1);
      });
      document.querySelector(".smSearch").click();
    })()`);
    await page.waitFor('!!document.querySelector(".top.searching")', "compact search open");
    await page.assertActiveElement(".search input", "compact search open");
    for (const query of ["", "edge"]) {
      if (query) await page.insertText(query);
      for (const size of [20, 22, 24, 32]) {
        await page.eval(
          `document.documentElement.style.setProperty("--search-font-size", "${size}px")`,
        );
        const { left, right, top, bottom } = await page.eval<DOMRect>(
          'document.querySelector(".search input").getBoundingClientRect().toJSON()',
        );
        for (const x of [left + 1, (left + right) / 2, right - 1, right - 2, right - 3]) {
          for (const y of [top + 1, bottom - 1]) {
            await page.eval('document.querySelector(".search input").blur()');
            await page.raf(2);
            await page.tapAt(x, y);
            await page.raf(2);
            const point = `${size}px touch at (${x}, ${y}) with query ${JSON.stringify(query)}`;
            await page.assertActiveElement(".search input", point);
            assert.deepEqual(
              await page.eval(`({
                query: document.querySelector(".search input").value,
                submits: document.querySelector(".search").dataset.submits,
                url: location.href,
              })`),
              { query, submits: "0", url: new URL("/", baseUrl).href },
              point,
            );
          }
        }
      }
    }
    const heights = await page.eval<number[]>(`(() => {
      document.documentElement.style.setProperty("--search-font-size", "40px");
      return [...document.querySelectorAll(".search .ib")].map(b => b.getBoundingClientRect().height);
    })()`);
    assert.deepEqual(heights, [44, 44, 44]);
    for (const button of [".erase", ".searchBack", ".searchButton"]) {
      if (button === ".searchButton") {
        await page.eval('document.querySelector(".smSearch").click()');
        await page.assertActiveElement(".search input", "search reopened");
        await page.insertText("edge");
      }
      const center = await page.eval<{ x: number; y: number }>(`(() => {
        const rect = document.querySelector(".search ${button}").getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      })()`);
      await page.tapAt(center.x, center.y);
      await page.raf(2);
      if (button === ".erase") {
        assert.equal(await page.eval('document.querySelector(".search input").value'), "");
        await page.assertActiveElement(".search input", "Clear refocuses the search field");
      } else if (button === ".searchBack") {
        await page.waitFor('!document.querySelector(".top.searching")', "Back closes search");
      }
    }
    await page.waitFor(
      'new URLSearchParams(location.search).get("q") === "edge"',
      "search submitted",
    );
  });
});

test("regression: compact search edges work with the browser minimum font size", async () => {
  const minimumFontSize = 20;
  const browser = await CdpBrowser.launch({ minimumFontSize });
  try {
    const page = await browser.openPage(375, 900);
    await page.setViewport(375, 900, true);
    await page.setTouchEmulation(true);
    await page.goto(baseUrl);
    await page.waitFor('document.readyState === "complete"', "Home loaded");
    await page.eval('document.querySelector(".smSearch").click()');
    await page.waitFor('!!document.querySelector(".top.searching")', "compact search open");
    await page.eval("document.fonts.ready.then(() => true)");
    const applied = await page.eval(`(() => {
      const probe = document.createElement("span");
      probe.style.cssText = "position:fixed;display:inline-block;font-size:10px;line-height:1";
      probe.textContent = "A";
      document.body.append(probe);
      const height = probe.getBoundingClientRect().height;
      probe.remove();
      return height;
    })()`);
    assert.equal(applied, minimumFontSize, "Chromium applies the profile's minimum font size");
    await page.assertActiveElement(".search input", "compact search open");
    const query = "edge";
    await page.insertText(query);
    const url = await page.eval("location.href");
    const { left, right, top, bottom } = await page.eval<DOMRect>(
      'document.querySelector(".search input").getBoundingClientRect().toJSON()',
    );
    const points = [
      [(left + right) / 2, bottom - 1],
      [left + 1, top + 1],
      [right - 1, top + 1],
      [left + 1, bottom - 1],
      [right - 1, bottom - 1],
    ];
    for (const [x, y] of points) {
      await page.eval('document.querySelector(".search input").blur()');
      await page.raf(2);
      await page.tapAt(x, y);
      await page.raf(2);
      const point = `touch at (${x}, ${y}) with a ${minimumFontSize}px browser minimum`;
      await page.assertActiveElement(".search input", point);
      assert.deepEqual(
        await page.eval(
          '({ query: document.querySelector(".search input").value, url: location.href })',
        ),
        { query, url },
        point,
      );
    }
  } finally {
    await browser.close();
  }
});

test("compact search reserves its own height with a larger default font", async () => {
  await withBrowserPage(async (page) => {
    await page.setViewport(320, 238, true);
    await page.send("Page.setFontSizes", { fontSizes: { standard: 32 } });
    await page.goto(baseUrl);
    await page.eval('document.querySelector(".coverPlay").click()');
    await page.waitFor(
      'Boolean(document.querySelector(".dock .seek input:enabled"))',
      "dock ready",
    );
    await page.raf(3);
    assert.equal(await page.eval("getComputedStyle(document.documentElement).fontSize"), "32px");
    const metrics = `(() => {
      const header = document.querySelector(".top");
      return [header.offsetHeight, getComputedStyle(header).top,
        getComputedStyle(document.documentElement).scrollPaddingTop];
    })()`;
    const closed = await page.eval(metrics);
    await page.eval('document.querySelector(".smSearch").click()');
    await page.waitFor('Boolean(document.querySelector(".search input:focus"))', "search open");
    await page.eval("document.activeElement.blur()");
    await page.raf(3);
    assert.deepEqual(await page.eval(metrics), closed);
  });
});

for (const minimumFontSize of [24, 40]) {
  test(`search and dock leave a full focus outline at a ${minimumFontSize}px minimum`, async () => {
    await ensureBrowserSession();
    const browser = await CdpBrowser.launch({ minimumFontSize });
    try {
      const page = await browser.openPage(320, 600);
      await page.setViewport(320, minimumFontSize === 24 ? 220 : 600, true);
      await page.goto(baseUrl);
      if (minimumFontSize === 40)
        await page.send("Network.setBlockedURLs", { urls: ["*file-bucket*"] });
      await page.eval('document.querySelector(".coverPlay").click()');
      const ready = minimumFontSize === 40 ? ".dock [role=alert]" : ".dock .seek input:enabled";
      await page.waitFor(`Boolean(document.querySelector("${ready}"))`, "player mounted");
      await page.eval(`(() => {
        document.querySelector(".smSearch").click();
        document.querySelector(".song .name").textContent = "Synthetic tune 合成の作品";
        document.querySelector("main").style.paddingBottom = "200vh";
        const error = document.querySelector(".dock [role=alert]");
        if (error) error.textContent = "再生できません。".repeat(40);
      })()`);
      await page.waitFor('Boolean(document.querySelector(".search input:focus"))', "search open");
      await page.raf(3);
      await page.eval(
        `document.querySelector(".song .artist").focus({preventScroll:true}); scrollTo(0,600)`,
      );
      await page.raf(3);
      assert.equal(await page.eval("scrollY"), 600);
      await page.pressKey("Tab", { shift: true });
      await page.raf(3);
      await page.assertActiveElement(".song .name:focus-visible", "focused title");
      const gaps = await page.eval<number[]>(`(() => {
        const link = document.activeElement;
        const style = getComputedStyle(link);
        const ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
        const box = link.getBoundingClientRect();
        return [ring, box.top - ring - document.querySelector(".top").getBoundingClientRect().bottom,
          document.querySelector(".dock").getBoundingClientRect().top - box.bottom - ring];
      })()`);
      assert.ok(
        gaps[0] > 0 && gaps.every((gap) => gap >= 0),
        JSON.stringify({ minimumFontSize, gaps }),
      );
    } finally {
      await browser.close();
    }
  });
}

test("regression: compact search leaves room for a scrolled focus outline", async () => {
  await withBrowserPage(async (page) => {
    await page.setViewport(320, 740);
    await page.goto(baseUrl);
    await page.waitFor('document.readyState === "complete"', "Home loaded");
    const padding = "getComputedStyle(document.documentElement).scrollPaddingTop";
    const normal = await page.eval<string>(padding);
    await page.eval(`(() => {
      document.documentElement.style.setProperty("--search-font-size", "40px");
      document.querySelector(".smSearch").click();
      document.querySelector("main").style.paddingBottom = "200vh";
    })()`);
    await page.waitFor('!!document.querySelector(".top.searching")', "compact search open");
    await page.pressKey("Tab");
    await page.eval(`(() => {
      const target = document.querySelector(".feed .sort button");
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "start", behavior: "instant" });
    })()`);
    await page.raf(2);
    const clearance = await page.eval<{ width: number; offset: number; gap: number }>(`(() => {
      const target = document.activeElement;
      const style = getComputedStyle(target);
      return {
        width: parseFloat(style.outlineWidth),
        offset: parseFloat(style.outlineOffset),
        gap: target.getBoundingClientRect().top - document.querySelector(".top").getBoundingClientRect().bottom,
      };
    })()`);
    await page.assertActiveElement(".feed .sort button:focus-visible", "focused feed sort button");
    assert.ok(
      clearance.width > 0 && clearance.gap >= Math.max(0, clearance.width + clearance.offset),
      JSON.stringify(clearance),
    );
    await page.eval('document.querySelector(".searchBack").click()');
    await page.waitFor('!document.querySelector(".top.searching")', "Back closes search");
    assert.equal(await page.eval(padding), normal);
  });
});

test("feed search restores keywords and selected tags from a single q", async () => {
  await withBrowserPage(async (page, tuneId) => {
    const path = "/?sort=popular&q=Regression+%23e2e-alpha";
    await page.goto(new URL("/?sort=popular", baseUrl).href);
    await page.waitFor('Boolean(document.querySelector(".search input"))', "search field");
    await page.eval('document.querySelector(".search input").focus()');
    await page.insertText("＃E2E-ALPHA Regression #e2e-alpha");
    await page.pressKey("Enter");
    await page.waitFor(`location.pathname + location.search === "${path}"`, "combined search");
    await page.goto(new URL("/?q=%23e2e-alpha+Regression&sort=popular", baseUrl).href);
    const card = `#cardTag-${tuneId}`;
    await page.waitFor(
      `document.querySelector(".search input")?.value === "Regression" &&
       document.querySelector("${card}")?.getAttribute("aria-pressed") === "true"`,
      "restored search and matching card",
    );
    await page.eval(`document.querySelector("${card}").click()`);
    await page.waitFor('location.search === "?sort=popular&q=Regression"', "tag removed");
    await page.eval("history.back()");
    await page.waitFor(
      `document.querySelector("${card}")?.getAttribute("aria-pressed") === "true"`,
      "tag restored",
    );
    await page.eval("history.forward()");
    await page.waitFor(
      `document.querySelector("${card}")?.getAttribute("aria-pressed") === "false"`,
      "tag removed again",
    );
  });
});

test("regression: held Enter repeats neither oscillate dialogs nor close visibility confirmation", async () => {
  await withBrowserPage(async (page, tuneId) => {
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
    await page.waitFor(
      `Boolean(document.querySelector("dialog[open] #titleField"))`,
      "edit dialog",
    );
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
});

test("regression: Watch keyboard omits only the outer strokes in normal view", async () => {
  await withBrowserPage(async (page, tuneId) => {
    await openTunePage(page, tuneId);
    await page.waitFor(`Boolean(document.querySelector(".centerplay:enabled"))`, "player ready");

    async function readKeyboard() {
      await page.raf(2);
      return page.eval<{ left: number; right: number; divider: number; fill: number }>(`(() => {
        const canvas = document.querySelector(".stageArt");
        const ctx = canvas.getContext("2d");
        // 黒鍵より下の行を読むと、白鍵の境界だけを比較できる。
        const y = Math.floor(canvas.height * 0.96);
        const red = (x) => ctx.getImageData(x, y, 1, 1).data[0];
        const center = Math.floor(canvas.width / 2);
        return {
          left: red(0),
          right: red(canvas.width - 1),
          divider: Math.min(red(center - 1), red(center)),
          fill: red(center + 3),
        };
      })()`);
    }

    for (const width of [640, 641, 1280]) {
      await page.setViewport(width, 900);
      const { left, right, divider, fill } = await readKeyboard();
      assert.equal(fill, 0xdf, `${width}px white-key fill`);
      assert.equal(left, fill, `${width}px left edge`);
      assert.equal(right, fill, `${width}px right edge`);
      assert.ok(divider < fill, `${width}px internal divider`);
    }

    await page.eval(`document.querySelector(".expBtn").click()`);
    await page.waitFor(`Boolean(document.querySelector(".view.full"))`, "fullscreen entered");
    const { left, right, fill } = await readKeyboard();
    assert.ok(left < fill, "fullscreen left edge");
    assert.ok(right < fill, "fullscreen right edge");
  });
});

test("regression: viewer keeps focus ring pseudo-element mounted and preserves deck controls in fullscreen and narrow width", async () => {
  await withBrowserPage(async (page, tuneId) => {
    await openTunePage(page, tuneId);
    await page.waitFor(`Boolean(document.querySelector(".centerplay:enabled"))`, "player ready");

    async function assertViewerAndDeck(mode: string, expectedPosition: "fixed" | "relative") {
      // フォーカス前でも.viewerの包含ブロックと::after疑似要素が常設されていることを確かめる。
      await page.eval(`document.querySelector(".centerplay").focus()`);
      await page.raf(2);
      const beforeFocus = await page.eval<{
        focusVisible: boolean;
        position: string;
        afterContent: string;
        afterVisibility: string;
      }>(
        `(() => {
          const viewer = document.querySelector(".viewer");
          const style = getComputedStyle(viewer);
          const after = getComputedStyle(viewer, "::after");
          return {
            focusVisible: Boolean(viewer?.matches(":focus-visible")),
            position: style.position,
            afterContent: after.content,
            afterVisibility: after.visibility,
          };
        })()`,
      );
      assert.equal(
        beforeFocus.focusVisible,
        false,
        `${mode}: .viewer must not match :focus-visible before focus`,
      );
      assert.equal(
        beforeFocus.position,
        expectedPosition,
        `${mode}: .viewer must keep position ${expectedPosition} before focus`,
      );
      assert.notEqual(
        beforeFocus.afterContent,
        "none",
        `${mode}: .viewer::after must stay mounted before focus`,
      );
      assert.equal(
        beforeFocus.afterVisibility,
        "hidden",
        `${mode}: .viewer::after should be hidden before focus`,
      );

      // 時刻表示のクリックで.viewerへフォーカスを移し、Spaceで再生切替と:focus-visibleを同時に起こす。
      const clockPoint = await page.eval<{ x: number; y: number } | null>(
        `(() => {
          const clock = document.querySelector(".deck .clock");
          if (!clock) return null;
          clock.scrollIntoView({ block: "center" });
          const rect = clock.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        })()`,
      );
      assert.ok(clockPoint, `${mode}: missing .deck .clock coordinate`);
      await page.clickAt(clockPoint.x, clockPoint.y);
      await page.raf(2);
      await page.assertActiveElement(".viewer", `${mode} clicking .clock moves focus to .viewer`);

      await page.pressKey(" ");
      await page.raf(2);
      await page.assertActiveElement(".viewer", `${mode} viewer stays focused after Space`);
      const snapshot = await page.eval<{
        focusVisible: boolean;
        afterContent: string;
        afterVisibility: string;
        line: { width: number; height: number } | null;
        seek: { width: number; height: number } | null;
      }>(
        `(() => {
          const viewer = document.querySelector(".viewer");
          const after = getComputedStyle(viewer, "::after");
          const line = document.querySelector(".deck > .line")?.getBoundingClientRect();
          const seek = document.querySelector(".deck > .seek")?.getBoundingClientRect();
          return {
            focusVisible: Boolean(viewer?.matches(":focus-visible")),
            afterContent: after.content,
            afterVisibility: after.visibility,
            line: line ? { width: line.width, height: line.height } : null,
            seek: seek ? { width: seek.width, height: seek.height } : null,
          };
        })()`,
      );
      assert.equal(snapshot.focusVisible, true, `${mode}: .viewer must match :focus-visible`);
      assert.notEqual(
        snapshot.afterContent,
        "none",
        `${mode}: .viewer::after must stay mounted on :focus-visible`,
      );
      assert.equal(
        snapshot.afterVisibility,
        "visible",
        `${mode}: .viewer::after must become visible on :focus-visible`,
      );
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
    await assertViewerAndDeck("fullscreen", "fixed");
    await page.pressKey("Escape");
    await page.waitFor(`!document.querySelector(".view.full")`, "fullscreen exited");

    // 狭幅 (640px以下)
    await page.setViewport(375, 740);
    await page.raf(3);
    await assertViewerAndDeck("narrow 375x740", "relative");
  });
});

test("regression: short Watch keeps the deck and mixer in normal flow", async () => {
  await withBrowserPage(async (page, tuneId) => {
    await openTunePage(page, tuneId);
    await page.setViewport(316, 191);
    await page.waitFor('Boolean(document.querySelector(".channels .s"))', "mixer ready");
    await page.eval(`(() => {
      const channels = document.querySelector(".channels");
      const solo = channels.querySelector(".s").getBoundingClientRect();
      channels.scrollLeft += Math.max(0, solo.right - channels.getBoundingClientRect().right + 1);
      const mixer = document.querySelector(".mixbar").getBoundingClientRect();
      window.scrollBy(0, mixer.bottom - innerHeight + 4);
    })()`);
    await page.raf(2);
    const layout = await page.eval<{
      stageRatio: number;
      deckFits: boolean;
      mixerHit: boolean;
      soloHit: boolean;
    }>(
      `(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        const hits = selector => {
          const { left, top, width, height } = rect(selector);
          return Boolean(document.elementFromPoint(left + width / 2, top + height / 2)?.closest(selector));
        };
        const deck = rect(".deck");
        const stage = rect(".stage");
        const viewer = rect(".viewer");
        const mixer = rect(".mixbar");
        return {
          stageRatio: stage.width / stage.height,
          deckFits: deck.bottom <= viewer.bottom + 1 && deck.bottom <= mixer.top + 1,
          mixerHit: hits(".mixOpen"),
          soloHit: hits(".channels .s"),
        };
      })()`,
    );
    const { stageRatio, ...controls } = layout;
    assert.ok(Math.abs(stageRatio - 16 / 9) < 0.001, "stage retains its aspect ratio");
    assert.deepEqual(controls, { deckFits: true, mixerHit: true, soloHit: true });
  });
});

test("regression: Watch fills the player column through height changes and rotation", async () => {
  await withBrowserPage(async (page, tuneId) => {
    await openTunePage(page, tuneId);
    await page.setViewport(481, 440, true);
    await page.setTouchEmulation(true);
    await page.send("Emulation.setSafeAreaInsetsOverride", {
      insets: { top: 0, left: 24, right: 24, bottom: 16 },
    });
    await page.raf(2);
    await page.eval(`(async () => {
      await document.fonts.ready;
      const sizes = [...document.querySelectorAll(".deck, .deck *")].map(
        node => [node, parseFloat(getComputedStyle(node).fontSize)]
      );
      for (const [node, size] of sizes) node.style.fontSize = size * 2 + "px";
    })()`);

    for (const [width, height] of [
      [481, 440],
      [481, 191],
      [700, 559],
      [700, 560],
      [700, 561],
      [440, 481],
      [1280, 800],
    ]) {
      await page.setViewport(width, height, true);
      await page.raf(2);
      const layout = await page.eval<{
        available: number;
        stageWidth: number;
        stageHeight: number;
        deckGap: number;
        mixerGap: number;
      }>(`(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        const stage = rect(".stage");
        const viewerRect = rect(".viewer");
        const deck = rect(".deck");
        const viewer = getComputedStyle(document.querySelector(".viewer"));
        return {
          available: viewerRect.width - parseFloat(viewer.borderLeftWidth) - parseFloat(viewer.borderRightWidth),
          stageWidth: stage.width,
          stageHeight: stage.height,
          deckGap: deck.top - stage.bottom,
          mixerGap: rect(".mixbar").top - deck.bottom,
        };
      })()`);
      assert.ok(
        Math.abs(layout.stageWidth - layout.available) < 0.1 &&
          Math.abs(layout.stageHeight - (layout.available * 9) / 16) < 0.1,
        `${width}×${height}: ${JSON.stringify(layout)}`,
      );
      assert.ok(
        Math.abs(layout.deckGap) < 0.1 && Math.abs(layout.mixerGap - 1) < 0.1,
        "deck and mixer follow the stage",
      );
    }
  });
});

async function swipeWatch(
  page: CdpPage,
  selector: string,
  x: number,
  y: number,
  path: readonly (readonly [number, number])[] = [
    [0, -15],
    [0, -30],
    [0, -45],
    [0, -60],
    [0, -75],
  ],
) {
  const before = await page.eval<{ time: string; elapsed: string; scroll: number }>(`(() => {
    const target = document.elementFromPoint(${x}, ${y});
    if (!target?.closest(${JSON.stringify(selector)})) throw Error("Swipe target missed");
    const seek = document.querySelector(".deck .seek input");
    const elapsed = document.querySelector(".deck .clock > span");
    const play = document.querySelector(".centerplay");
    const transport = document.querySelector(".deck .transport");
    const events = [];
    const observer = new MutationObserver(rows => {
      for (const {attributeName, oldValue, target} of rows) {
        if (target === seek || attributeName === "aria-busy" ||
          oldValue?.split(" ").includes("on") || target.classList.contains("on")) {
          events.push({attributeName, oldValue, value: target.getAttribute(attributeName)});
        }
      }
    });
    observer.observe(seek, {attributes:true, attributeOldValue:true, attributeFilter:["aria-valuetext", "style", "value"]});
    for (const button of [play, transport]) {
      observer.observe(button, {attributes:true, attributeOldValue:true, attributeFilter:["aria-busy", "class"]});
    }
    for (const type of ["click", "input", "change"]) {
      document.addEventListener(type, event => {
        if (event.target.closest(".viewer")) events.push({type, value: event.target.value});
      }, true);
    }
    window.watchSwipe = () => ({
      time: seek.getAttribute("aria-valuetext"), elapsed: elapsed.textContent, scroll: scrollY,
      playing: play.classList.contains("on"),
      pending: [play,transport].some(button => button.getAttribute("aria-busy") === "true"),
      events,
    });
    return window.watchSwipe();
  })()`);
  await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (const [dx, dy] of path) {
    await page.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: x + dx, y: y + dy }],
    });
    await page.raf();
  }
  await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitFor(`scrollY > ${before.scroll + 8}`, "swipe scrolls the page");
  await page.raf();
  const after = await page.eval<{
    time: string;
    elapsed: string;
    playing: boolean;
    pending: boolean;
    events: unknown[];
  }>("window.watchSwipe()");
  assert.equal(after.time, before.time, "swipe preserves the actual seek position");
  assert.equal(after.elapsed, before.elapsed);
  assert.equal(after.playing || after.pending, false);
  assert.deepEqual(after.events, [], "no click, transient seek or pending playback");
}

test("regression: short Watch fills the safe width and scrolls from the stage", async () => {
  await withBrowserPage(async (page, tuneId) => {
    await openTunePage(page, tuneId);
    await page.setViewport(568, 240, true);
    await page.setTouchEmulation(true);
    await page.send("Emulation.setSafeAreaInsetsOverride", {
      insets: { top: 0, left: 24, right: 24, bottom: 16 },
    });
    await page.waitFor('Boolean(document.querySelector(".mixOpen"))', "mixer ready");
    await page.raf(2);
    const { stageWidth, stageHeight, deckGap, mixerGap, deckLeft, deckRight } = await page.eval<{
      deckLeft: number;
      deckRight: number;
      stageWidth: number;
      stageHeight: number;
      deckGap: number;
      mixerGap: number;
    }>(`(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect();
      const stage = rect(".stage");
      const deck = rect(".deck");
      return {
        stageWidth: stage.width,
        stageHeight: stage.height,
        deckLeft: deck.left,
        deckRight: innerWidth - deck.right,
        deckGap: deck.top - stage.bottom,
        mixerGap: rect(".mixbar").top - deck.bottom,
      };
    })()`);
    assert.equal(stageWidth, 520);
    assert.ok(Math.abs(stageHeight - 292.5) < 0.1);
    assert.ok(deckLeft >= 24 && deckRight >= 24, "deck clears the side insets");
    assert.ok(Math.abs(deckGap) < 0.1 && Math.abs(mixerGap - 1) < 0.1);
    await page.waitFor('Boolean(document.querySelector(".centerplay:enabled"))', "player ready");
    await swipeWatch(page, ".stage", 284, 190);
  });
});

for (const [width, height, drift] of [
  [
    568,
    240,
    [
      [9, -2],
      [10, -20],
      [10, -45],
      [10, -80],
    ],
  ],
  [
    390,
    844,
    [
      [8, -6],
      [9, -14],
      [9, -30],
      [9, -55],
      [9, -80],
    ],
  ],
] as const) {
  test(`regression: Watch seek pans without activation at ${width}×${height}`, async () => {
    await withBrowserPage(async (page, tuneId) => {
      await openTunePage(page, tuneId);
      await page.setViewport(width, height, true);
      await page.setTouchEmulation(true);
      await page.waitFor(
        'Boolean(document.querySelector(".deck .seek input:enabled"))',
        "seek ready",
      );
      await page.eval(`(() => {
        const box = document.querySelector(".deck .seek").getBoundingClientRect();
        scrollTo(0, Math.max(0, scrollY + box.top - innerHeight / 2));
      })()`);
      await page.raf();
      const { x, y } = await page.eval<{ x: number; y: number }>(`(() => {
        const box = document.querySelector(".deck .seek").getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      })()`);
      await swipeWatch(page, ".deck .seek", x, y, drift);
    });
  });
}

test("regression: short Watch reveals center Play on Shift+Tab", async () => {
  await withBrowserPage(async (page, tuneId) => {
    await openTunePage(page, tuneId);
    await page.setViewport(568, 240, true);
    await page.setTouchEmulation(true);
    await page.send("Emulation.setSafeAreaInsetsOverride", {
      insets: { top: 0, left: 24, right: 24, bottom: 16 },
    });
    await page.waitFor('Boolean(document.querySelector(".centerplay:enabled"))', "player ready");
    await page.eval(`(() => {
      const transport = document.querySelector(".deck .transport");
      transport.scrollIntoView({block:"center"});
      transport.focus({preventScroll:true});
    })()`);
    await page.pressKey("Tab", { shift: true });
    await page.assertActiveElement(".deck .seek input", "seek focus");
    await page.pressKey("Tab", { shift: true });
    await page.assertActiveElement(".centerplay:focus-visible", "center Play focus");
    await page.raf();
    assert.ok(
      await page.eval(`(() => {
        const icon = document.querySelector(".centerplay svg").getBoundingClientRect();
        return icon.top >= document.querySelector("header.top").getBoundingClientRect().bottom &&
          icon.bottom <= innerHeight;
      })()`),
      "center Play icon is visible below the header",
    );
    const y = await page.eval<number>("scrollBy(0, 80), scrollY");
    await page.raf();
    assert.equal(await page.eval("scrollY"), y);
    await page.assertActiveElement(".centerplay", "manual scrolling preserves focus");
  });
});

for (const touch of [true, false]) {
  test(`regression: Watch Seek supports deliberate ${touch ? "touch" : "mouse"} without a keyboard ring`, async () => {
    await withBrowserPage(async (page, tuneId) => {
      await openTunePage(page, tuneId);
      await page.setViewport(touch ? 568 : 1280, touch ? 240 : 800, touch);
      await page.setTouchEmulation(touch);
      const seek = ".deck .seek input";
      await page.waitFor(`Boolean(document.querySelector("${seek}:enabled"))`, "seek ready");
      const { left, width, y } = await page.eval<{
        left: number;
        width: number;
        y: number;
      }>(`(() => {
        const seek = document.querySelector("${seek}");
        seek.scrollIntoView({block:"center"});
        const r = seek.getBoundingClientRect();
        return {left:r.left, width:r.width, y:r.top+r.height/2};
      })()`);
      const point = (fraction: number) => ({ x: left + width * fraction, y });
      const value = () => page.eval<number>(`+document.querySelector("${seek}").value`);
      if (touch) {
        await page.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [point(0.25)],
        });
        assert.equal(await value(), 0, "touch starts without seeking");
        await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      } else {
        const { x, y } = point(0.25);
        await page.clickAt(x, y);
      }
      await page.raf();
      assert.equal(await value(), 25);
      await page.assertActiveElement(seek, "pointer seek focuses the range");
      const outline = () =>
        page.eval<string>("getComputedStyle(document.activeElement).outlineStyle");
      assert.equal(await outline(), "none", "pointer focus has no keyboard ring");
      if (touch) {
        await page.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [point(0.75)],
        });
        await page.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
        assert.equal(await value(), 25, "cancel before intent preserves position");
        await page.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [point(0.25)],
        });
        await page.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [point(0.6)],
        });
        await page.waitFor(`+document.querySelector("${seek}").value === 60`, "live touch drag");
        await page.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
      } else {
        await page.send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          button: "left",
          buttons: 1,
          clickCount: 1,
          ...point(0.25),
        });
        await page.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          buttons: 1,
          ...point(0.6),
        });
        await page.waitFor(`+document.querySelector("${seek}").value === 60`, "live mouse drag");
        await page.send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          button: "left",
          buttons: 0,
          clickCount: 1,
          ...point(0.6),
        });
      }
      assert.equal(await value(), 60);
      await page.pressKey("ArrowRight");
      await page.assertActiveElement(seek, "keyboard seek keeps range focus");
      assert.equal(await value(), 61);
      assert.notEqual(await outline(), "none", "keyboard operation shows the focus ring");
    });
  });
}

test("regression: short Watch reveals center Play on keyboard pause", async () => {
  await withBrowserPage(async (page, tuneId) => {
    await openTunePage(page, tuneId);
    await page.setViewport(568, 240);
    await page.waitFor(
      'Boolean(document.querySelector(".deck .transport:enabled"))',
      "transport ready",
    );
    const focusTransport = () =>
      page.eval(`(() => {
      const transport = document.querySelector(".deck .transport");
      transport.scrollIntoView({block:"center"});
      transport.focus({preventScroll:true});
    })()`);
    await focusTransport();
    await page.pressKey("Enter");
    await page.waitFor('Boolean(document.querySelector(".centerplay.on"))', "playing");
    await focusTransport();
    await page.pressKey("Enter");
    await page.waitFor('Boolean(document.querySelector(".centerplay:not(.on) svg"))', "paused");
    await page.assertActiveElement(
      ".centerplay:focus-visible",
      "keyboard pause focuses center Play",
    );
    await page.raf();
    assert.ok(
      await page.eval(`(() => {
        const icon = document.querySelector(".centerplay svg").getBoundingClientRect();
        return icon.top >= document.querySelector("header.top").getBoundingClientRect().bottom &&
          icon.bottom <= innerHeight;
      })()`),
      "keyboard pause reveals the center icon",
    );
  });
});

test("regression: fullscreen Watch centers the overlay and keeps the seek and gear reachable", async () => {
  await withBrowserPage(async (page, tuneId) => {
    await openTunePage(page, tuneId);
    await page.waitFor('Boolean(document.querySelector(".centerplay:enabled"))', "player ready");
    await page.eval('document.querySelector(".expBtn").click()');
    await page.waitFor('Boolean(document.querySelector(".view.full"))', "fullscreen entered");

    for (const [width, height, overlay, hideIcon] of [
      [1280, 900, false, false],
      [800, 500, true, false],
      [568, 200, true, true],
    ] as const) {
      await page.setViewport(width, height);
      await page.raf(2);
      const layout = await page.eval<{
        ratio: number;
        stageFits: boolean;
        centered: boolean;
        iconHidden: boolean;
        seekHits: boolean;
      }>(
        `(() => {
          const stage = document.querySelector(".stage").getBoundingClientRect();
          const seek = document.querySelector(".deck .seek input").getBoundingClientRect();
          return {
            ratio: stage.width / stage.height,
            stageFits: stage.top >= -1 && stage.bottom <= innerHeight + 1,
            centered: Math.abs(stage.top + stage.height / 2 - innerHeight / 2) < 1,
            iconHidden: getComputedStyle(document.querySelector(".centerplay svg")).visibility === "hidden",
            seekHits: Boolean(document.elementFromPoint(
              seek.left + seek.width / 2, seek.top + seek.height / 2
            )?.closest(".deck .seek")),
          };
        })()`,
      );
      assert.ok(Math.abs(layout.ratio - 16 / 9) < 0.01);
      assert.ok(layout.stageFits);
      assert.ok(layout.seekHits);
      if (overlay) assert.ok(layout.centered, "overlay stage is vertically centered");
      assert.equal(layout.iconHidden, hideIcon, "center icon clears the seek");
      await page.eval('document.querySelector(".frameBtn").focus()');
      await page.pressKey("Enter");
      await page.waitFor(
        'Boolean(document.querySelector("#ratePanel:popover-open"))',
        "gear opened",
      );
      await page.assertActiveElement(
        '#ratePanel [aria-pressed="true"]',
        "selected frame rate focused",
      );
      assert.ok(
        await page.eval<boolean>(`(() => {
        const { top, left, right, bottom } = document.querySelector("#ratePanel").getBoundingClientRect();
        return top >= 7 && left >= 7 && right <= innerWidth - 7 && bottom <= innerHeight - 7;
      })()`),
      );
      if (!overlay) {
        assert.ok(
          await page.eval<boolean>(`(() => {
            const panel = document.querySelector("#ratePanel").getBoundingClientRect();
            const gear = document.querySelector(".frameBtn").getBoundingClientRect();
            return Math.abs(gear.top - panel.bottom - 8) < 1 && Math.abs(gear.right - panel.right) < 1;
          })()`),
          "panel is 8px above and right-aligned to gear",
        );
      }
      await page.pressKey("Escape");
      await page.assertActiveElement(".frameBtn", "gear restored focus");
    }

    await page.pressKey("Escape");
    await page.waitFor('!document.querySelector(".view.full")', "fullscreen exited");
    await page.assertActiveElement(".expBtn", "fullscreen restored focus");
    await page.setViewport(1280, 500);
    await page.eval(
      'scrollBy(0, document.querySelector(".frameBtn").getBoundingClientRect().top - 90)',
    );
    await page.raf(2);
    await page.eval('document.querySelector(".frameBtn").focus({ preventScroll: true })');
    await page.pressKey("Enter");
    await page.waitFor(
      'Boolean(document.querySelector("#ratePanel:popover-open"))',
      "gear opened below",
    );
    assert.ok(
      await page.eval<boolean>(`(() => {
        const panel = document.querySelector("#ratePanel").getBoundingClientRect();
        const gear = document.querySelector(".frameBtn").getBoundingClientRect();
        return Math.abs(panel.top - gear.bottom - 8) < 1 && panel.bottom <= innerHeight - 7;
      })()`),
      "panel opens below when the upper side is too short",
    );
    await page.pressKey("Escape");
    await page.assertActiveElement(".frameBtn", "gear restored focus from below");
  });
});

test("regression: tapping tag gap or hint focuses #tagField without removing tags", async () => {
  await withBrowserPage(async (page, tuneId) => {
    await openTunePage(page, tuneId);
    await page.eval(`document.querySelector(".ownerActions .minor").click()`);
    await page.waitFor(`Boolean(document.querySelector("#tagField"))`, "tag field");
    await page.eval(`
      window.tagResizeErrors = [];
      addEventListener("error", (event) => {
        if (event.message.includes("ResizeObserver")) window.tagResizeErrors.push(event.message);
      });
    `);

    // タグをもう1件追加し、複数タグと余白がある状態にする。
    await page.eval(`document.querySelector("#tagField").focus()`);
    await page.insertText("e2e-beta");
    await page.pressKey("Enter");
    await page.waitFor(
      `document.querySelectorAll("#tokens .token").length === 2`,
      "two tags rendered",
    );

    async function verifyPoints(mode: string, useTouch: boolean) {
      await page.eval(
        `document.querySelector(".dialogHead h2").setAttribute("tabindex", "-1"); document.querySelector(".dialogHead h2").focus();`,
      );
      await page.raf(2);

      // スクロール後の座標で、入力欄本体やタグボタンではない余白を狙う。
      const gap = await page.eval<{
        x: number;
        y: number;
        isGap: boolean;
        hit: string;
      } | null>(
        `(() => {
          const boxEl = document.querySelector(".tagBox");
          const tokens = [...document.querySelectorAll("#tokens .token")];
          const fieldEl = document.querySelector("#tagField");
          const toggleEl = document.querySelector(".tagToggle");
          if (!boxEl || !tokens.length || !fieldEl || !toggleEl) return null;
          boxEl.scrollIntoView({ block: "center" });
          const last = tokens.at(-1).getBoundingClientRect();
          const field = fieldEl.getBoundingClientRect();
          const toggle = toggleEl.getBoundingClientRect();
          const y = last.top + last.height / 2;
          const sameRow = field.top < last.bottom - 1 && field.bottom > last.top + 1;
          const rightLimit = sameRow ? field.left : toggle.left - 4;
          const x = sameRow ? (last.right + field.left) / 2 : Math.min(last.right + 12, rightLimit);
          if (!(x > last.right && x < rightLimit)) return null;
          const hit = document.elementFromPoint(x, y);
          const isGap = Boolean(
            hit && hit.closest(".tagBox") && !hit.closest("#tagField, .token, .tagToggle"),
          );
          return {
            x,
            y,
            isGap,
            hit: hit ? hit.tagName + (hit.id ? "#" + hit.id : "") + (hit.className ? "." + String(hit.className).trim().replace(/\\s+/g, ".") : "") : "null",
          };
        })()`,
      );
      assert.ok(gap, `${mode}: missing tag gap coordinate`);
      assert.equal(
        gap.isGap,
        true,
        `${mode}: gap coordinate did not hit tag box margin (got ${gap.hit})`,
      );

      // 接触半径を付けてタッチ補正を有効にし、空ラベル除去時の誤削除を検出できるようにする。
      if (useTouch) await page.tapAt(gap.x, gap.y, { radiusX: 20, radiusY: 20 });
      else await page.clickAt(gap.x, gap.y);
      await page.raf(2);
      assert.equal(
        await page.eval<number>(`document.querySelectorAll("#tokens .token").length`),
        2,
        `${mode}: clicking/tapping tag gap removed a tag`,
      );
      await page.assertActiveElement("#tagField", `${mode} tag gap focuses #tagField`);

      await page.eval(`document.querySelector(".dialogHead h2").focus()`);
      await page.raf(2);
      const hint = await page.eval<{ x: number; y: number; isHint: boolean; hit: string } | null>(
        `(() => {
          const hintEl = document.querySelector("#tagHint");
          if (!hintEl) return null;
          hintEl.scrollIntoView({ block: "center" });
          const rect = hintEl.getBoundingClientRect();
          const x = rect.left + Math.min(40, rect.width / 2);
          const y = rect.top + rect.height / 2;
          const hit = document.elementFromPoint(x, y);
          return {
            x,
            y,
            isHint: Boolean(hit?.closest("#tagHint")),
            hit: hit ? hit.tagName + (hit.id ? "#" + hit.id : "") : "null",
          };
        })()`,
      );
      assert.ok(hint, `${mode}: missing #tagHint coordinate`);
      assert.equal(hint.isHint, true, `${mode}: hint coordinate hit ${hint.hit}`);

      if (useTouch) await page.tapAt(hint.x, hint.y, { radiusX: 20, radiusY: 20 });
      else await page.clickAt(hint.x, hint.y);
      await page.raf(2);
      assert.equal(
        await page.eval<number>(`document.querySelectorAll("#tokens .token").length`),
        2,
        `${mode}: clicking/tapping #tagHint removed a tag`,
      );
      await page.assertActiveElement("#tagField", `${mode} #tagHint focuses #tagField`);
    }

    // 狭幅タッチを先に検証し、空ラベル除去時のタグ誤削除を直接検出する。
    await page.setViewport(375, 740, true);
    await page.setTouchEmulation(true);
    await page.raf(3);
    await verifyPoints("narrow touch tap", true);

    await page.setTouchEmulation(false);
    await page.setViewport(1280, 800, false);
    await page.raf(3);
    await verifyPoints("desktop click", false);

    async function fieldGeometry() {
      return page.eval<{
        topInset: number;
        bottomInset: number;
        toggleOffset: number;
        frameHeight: number;
        fieldHeight: number;
        rowGap: number;
        labelGap: number;
        hintGap: number;
        faceGap: number;
      }>(`
        (() => {
          const box = document.querySelector(".tagBox");
          const toggle = document.querySelector(".tagToggle").getBoundingClientRect();
          const rect = box.getBoundingClientRect();
          const frame = getComputedStyle(box, "::before");
          const field = document.querySelector("#tagField").getBoundingClientRect();
          const tokens = box.querySelectorAll(".token");
          const frameTop = rect.top + parseFloat(frame.top);
          const frameBottom = rect.bottom - parseFloat(frame.bottom);
          return {
            topInset: tokens[0].getBoundingClientRect().top - rect.top,
            bottomInset: rect.bottom - field.bottom,
            toggleOffset: rect.bottom - toggle.bottom,
            frameHeight: rect.height - parseFloat(frame.top) - parseFloat(frame.bottom),
            fieldHeight: field.height,
            rowGap: field.top - tokens[tokens.length - 1].getBoundingClientRect().bottom,
            labelGap: frameTop - document.querySelector("#tagLabel").parentElement.getBoundingClientRect().bottom,
            hintGap: document.querySelector("#tagHint").getBoundingClientRect().top - frameBottom,
            faceGap: tokens[0].getBoundingClientRect().top + parseFloat(getComputedStyle(tokens[0], "::before").top) - frameTop,
          };
        })()
      `);
    }
    const single = await fieldGeometry();
    assert.equal(single.topInset, 0);
    assert.equal(single.bottomInset, 0);
    assert.equal(single.fieldHeight, 40);
    assert.equal(single.toggleOffset, 0);
    assert.equal(single.frameHeight, 36);

    await page.pressKey("Escape");
    await page.pressKey("ArrowDown");
    for (const width of [320, 1280]) {
      await page.setViewport(width, 800, width === 320);
      await page.raf(2);
      const placement = await page.eval(`(() => {
        const box = document.querySelector(".tagBox");
        const popup = box.querySelector(".tagPopup");
        const anchor = box.getBoundingClientRect();
        const bounds = popup.getBoundingClientRect();
        return {
          wrapped: box.hasAttribute("data-wrapped"),
          open: !popup.hidden,
          gap: popup.classList.contains("above") ? anchor.top - bounds.bottom : bounds.top - anchor.bottom,
        };
      })()`);
      assert.deepEqual(placement, { wrapped: width === 320, open: true, gap: 4 });
      await page.assertActiveElement("#tagField", "resizing retains combobox focus");
    }
    assert.deepEqual(await page.eval("window.tagResizeErrors"), []);

    await page.setViewport(320, 620, true);
    await page.setTouchEmulation(true);
    await page.insertText("synthetic-long-tag-for-wrapping");
    await page.pressKey("Enter");
    await page.waitFor('document.querySelectorAll("#tokens .token").length === 3', "third tag");
    const wrapped = await fieldGeometry();
    assert.equal(wrapped.topInset, 6);
    assert.equal(wrapped.bottomInset, 6);
    assert.equal(wrapped.fieldHeight, 44);
    assert.equal(wrapped.rowGap, 0);
    assert.equal(wrapped.toggleOffset, 6);
    assert.equal(wrapped.labelGap, 6);
    assert.equal(wrapped.hintGap, 6);
    assert.equal(wrapped.faceGap, 8);

    await page.pressKey("Escape");
    await page.pressKey("ArrowDown");
    await page.waitFor(
      '!!document.querySelector("#tagField").getAttribute("aria-activedescendant")',
      "active tag option",
    );
    await page.pressKey("Escape");
    await page.pressKey("Backspace");
    await page.waitFor(
      'document.querySelectorAll("#tokens .token").length === 2',
      "last tag removed",
    );
    await page.waitFor(
      'document.querySelector(".tagBox").hasAttribute("data-wrapped")',
      "narrow tags wrap",
    );
    await page.setTouchEmulation(false);
    await page.setViewport(1280, 800, false);
    await page.raf(3);
    assert.deepEqual(await fieldGeometry(), single);
    await page.assertActiveElement("#tagField", "tag removal retains combobox focus");

    await closeEditDialogIfOpen(page);
  });
});

test("regression: a site toast follows dock clearance without intercepting input", async () => {
  await withBrowserPage(async (page, tuneId) => {
    await page.setViewport(760, 350);
    await page.goto(baseUrl);
    const card = `article:has(a[href="/watch?v=${tuneId}"])`;
    const click = (selector: string) =>
      page.eval(`document.querySelector(${JSON.stringify(selector)}).click()`);
    await page.waitFor(`!!document.querySelector(${JSON.stringify(card)})`, "fixture card");
    await click(card + " .coverPlay");
    await page.waitFor('Boolean(document.querySelector(".dock"))', "dock mounted");
    await click(card + " button.more");
    await page.waitFor(
      `!!document.querySelector('dialog[open] button.row:not([aria-disabled="true"]):not([aria-busy="true"])')`,
      "card like action",
    );
    await click("dialog[open] button.row");
    await page.waitFor(`!!document.querySelector("output#toast.up")?.textContent`, "site toast");

    const position = () =>
      page.eval<{ bottom: number; dock: number; pointerEvents: string; scroll: number }>(`(() => {
        const toast = document.querySelector("#toast.up");
        return {
          bottom: innerHeight - toast.getBoundingClientRect().bottom,
          dock: document.querySelector(".dock")?.getBoundingClientRect().height ?? 0,
          pointerEvents: getComputedStyle(toast).pointerEvents,
          scroll: scrollY,
        };
      })()`);
    const wide = await position();
    assert.equal(wide.bottom, Math.max(110, wide.dock + 14));
    assert.equal(wide.pointerEvents, "none");
    await page.eval(`(() => {
      const pager = document.querySelector(".pageControls button")?.getBoundingClientRect();
      const toast = document.querySelector("#toast").getBoundingClientRect();
      if (pager) {
        window.scrollBy(0, pager.top + pager.height / 2 - toast.top - toast.height / 2);
      } else {
        window.scrollTo(0, scrollY > 0 ? 0 : document.documentElement.scrollHeight);
      }
    })()`);
    const scrolled = await position();
    assert.notEqual(scrolled.scroll, wide.scroll);
    assert.equal(scrolled.bottom, wide.bottom);

    await page.setViewport(759, 350);
    await page.waitFor(
      `document.querySelector(".dock").getBoundingClientRect().height > ${wide.dock}`,
      "two-row dock clearance",
    );
    const narrow = await position();
    assert.equal(narrow.bottom, Math.max(110, narrow.dock + 14));

    await click(".dock button[aria-label='Close']");
    await page.waitFor(`!document.querySelector(".dock")`, "dock closed");
    assert.equal((await position()).bottom, 110);
    await page.assertActiveElement(".top .logo", "dock close focus while toast is visible");
  });
});

test("regression: focus stays off BODY after like toggle and share URL copy", async () => {
  await withBrowserPage(async (page, tuneId) => {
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
    const shared = await page.eval<string>(
      `document.querySelector('dialog[open] input[type="url"]')?.value ?? navigator.clipboard.readText()`,
    );
    assert.equal(shared, new URL("/watch?v=" + tuneId, baseUrl).href);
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
});

test("profile links and sign-in preserve the public handle in one browser session", async () => {
  const { accountId, cookieHeader, tuneId } = await ensureBrowserSession();
  const comment = await withAuth(
    () => api.tunes.addComment(accountId, { tuneId, body: "Test", requestId: crypto.randomUUID() }),
    cookieHeader,
  );
  const { username } = comment.author;
  const path = "/@" + username;
  const uppercase = await fetch(new URL("/@" + username.toUpperCase() + "?next=ignored", baseUrl), {
    headers: { "user-agent": "Twitterbot", cookie: "chiptube-display=ja.dark.dark" },
  });
  assert.equal(uppercase.status, 200);
  const profileHead = (await uppercase.text()).match(/<head>[\s\S]*?<\/head>/)?.[0] ?? "";
  const canonical = "https://chiptu.be" + path;
  assert.ok(profileHead.includes(`rel="canonical" href="${canonical}"`));
  assert.ok(profileHead.includes(`property="og:url" content="${canonical}"`));
  assert.doesNotMatch(profileHead, /next=ignored|name="robots"[^>]*noindex/);
  for (const other of [
    "/users/" + username,
    "/profile/" + username,
    ...(["studio", "settings", "upload"].includes(username) ? [] : ["/" + username]),
    "/@@" + username,
    "/%40" + username,
  ]) {
    const response = await fetch(new URL(other, baseUrl), { redirect: "manual" });
    assert.equal(response.status, 404, other);
    await response.body?.cancel();
  }

  await withBrowserPage(async (page) => {
    await openTunePage(page, tuneId);
    await page.waitFor(`Boolean(document.querySelector(".comments article a"))`, "comment link");
    for (const selector of [".comments article a", ".author .byline"])
      assert.equal(
        await page.eval(`document.querySelector("${selector}").getAttribute("href")`),
        path,
      );
    const start = await page.eval("performance.timeOrigin");
    await page.eval(`document.querySelector(".author .byline").click()`);
    await page.waitFor(
      `location.pathname === "${path}" && Boolean(document.querySelector(".profileHeading h1"))`,
      "client navigation to profile",
    );
    assert.equal(await page.eval("performance.timeOrigin"), start);

    await page.send("Network.clearBrowserCookies");
    await page.goto(new URL(path + "?next=ignored", baseUrl).href);
    await page.waitFor(`document.title.includes("(@${username})")`, "profile metadata");
    assert.equal(await page.eval(`Boolean(document.querySelector(".profileHeading a"))`), false);
    await signInAsComposer(page, path);
    await page.waitFor(
      `Boolean(document.querySelector('.profileHeading a[href="/settings?tab=profile"]'))`,
      "profile owner controls",
    );
    for (const selector of [".avatarBtn", ".artist", "#accountPanel a"])
      assert.equal(
        await page.eval(`document.querySelector("${selector}").getAttribute("href")`),
        path,
      );
  });
});

test("URLs in descriptions, comments and local MIDI text open as safe links", async () => {
  const { accountId, cookieHeader } = await ensureBrowserSession();
  const url = "https://example.com/a_(b)?u=http://example.net";
  const long = "https://example.com/" + "a".repeat(300);
  const text = `出典 (${url})。\n<b>そのまま</b> ${long}`;
  const tune = await createTestTune(accountId, cookieHeader, "E2E Link Tune", "published");
  try {
    await withAuth(
      () => api.tunes.update(accountId, { id: tune.id, description: text }),
      cookieHeader,
    );
    await withAuth(
      () =>
        api.tunes.addComment(accountId, {
          tuneId: tune.id,
          body: text,
          requestId: crypto.randomUUID(),
        }),
      cookieHeader,
    );
    const midi = encodeSmf({
      format: 0,
      division: 480,
      tracks: [
        {
          events: [{ tick: 0, type: "meta", metaType: 0x01, data: new TextEncoder().encode(text) }],
          endTick: 480,
        },
      ],
    });
    await withBrowserPage(async (page) => {
      async function assertLinks(selector: string) {
        await page.waitFor(`Boolean(document.querySelector('${selector} a.textLink'))`, selector);
        const actual = await page.eval(`(() => {
          const block = document.querySelector('${selector}');
          return {
            text: block.textContent,
            elements: [...block.children].map((child) => child.tagName),
            whiteSpace: getComputedStyle(block).whiteSpace,
            overflow: block.scrollWidth > block.clientWidth,
            links: [...block.querySelectorAll("a")].map((a) => [
              a.getAttribute("href"),
              a.target,
              a.rel,
              getComputedStyle(a).textDecorationLine,
            ]),
          };
        })()`);
        assert.deepEqual(actual, {
          text,
          elements: ["A", "A"],
          whiteSpace: "pre-wrap",
          overflow: false,
          links: [url, long].map((href) => [href, "_blank", "ugc nofollow noopener", "underline"]),
        });
        // リンクは開かず、直前の要素からTabで移動できることだけを確かめる。
        await page.eval(`(() => {
          const block = document.querySelector('${selector}');
          block.tabIndex = -1;
          block.focus();
        })()`);
        await page.pressKey("Tab");
        await page.assertActiveElement(`${selector} a.textLink`, selector);
        assert.equal(
          await page.eval("getComputedStyle(document.activeElement).outlineStyle"),
          "solid",
        );
      }

      for (const width of [1280, 360]) {
        await page.setViewport(width, 800);
        await page.goto(new URL("/watch?v=" + tune.id, baseUrl).href);
        await assertLinks(".desc p");
        await assertLinks(".comments article p");
      }

      await page.eval(`document.querySelector(".user").click()`);
      await page.waitFor(`Boolean(document.querySelector("#accountPanel .menu button"))`, "menu");
      await page.eval(
        `[...document.querySelectorAll("#accountPanel .menu button")]
          .find((b) => /Preview a MIDI file|手元のMIDIを試聴/.test(b.textContent)).click()`,
      );
      await page.waitFor(
        `Boolean(document.querySelector('dialog[open] input[type="file"]'))`,
        "file",
      );
      await page.eval(`(() => {
        const input = document.querySelector('dialog[open] input[type="file"]');
        const files = new DataTransfer();
        files.items.add(new File([new Uint8Array(${JSON.stringify(Array.from(midi))})], "links.mid"));
        input.files = files.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      const viewText = `[...document.querySelectorAll("dialog[open] button")]
        .find((b) => /View embedded text|原文を確認/.test(b.textContent))`;
      await page.waitFor(`Boolean(${viewText})`, "embedded text button");
      await page.eval(`${viewText}.click()`);
      await assertLinks('dialog[open] p[dir="auto"]');
    });
  } finally {
    await withAuth(() => api.tunes.remove(accountId, tune.id), cookieHeader);
  }
});
