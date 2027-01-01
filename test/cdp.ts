import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

interface CdpResponse {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  sessionId?: string;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string };
}

interface KeyEventOptions {
  code?: string;
  keyCode?: number;
  text?: string;
  repeat?: boolean;
  shift?: boolean;
}

interface TouchPointOptions {
  radiusX?: number;
  radiusY?: number;
}

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "::1"] as const;
const LOCAL_HOST_SET = new Set<string>([...LOCAL_HOSTS, "[::1]"]);
const HOST_RESOLVER_RULES = `MAP * ~NOTFOUND, ${LOCAL_HOSTS.map((host) => `EXCLUDE ${host}`).join(", ")}`;

const KEY_DEFS: Record<string, { code: string; keyCode: number; text?: string }> = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" },
  Escape: { code: "Escape", keyCode: 27 },
  Tab: { code: "Tab", keyCode: 9 },
  " ": { code: "Space", keyCode: 32, text: " " },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  Backspace: { code: "Backspace", keyCode: 8 },
};

export function assertLocalBrowserUrl(url: string): URL {
  const parsed = new URL(url);
  if (!LOCAL_HOST_SET.has(parsed.hostname.toLowerCase())) {
    throw new Error(
      `Browser E2E tests only target local hosts (${LOCAL_HOSTS.join(", ")}), got: ${parsed.origin}`,
    );
  }
  return parsed;
}

function isRegularFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function findPlaywrightChromium(cacheDir: string, platform: NodeJS.Platform): string[] {
  if (!cacheDir || !existsSync(cacheDir)) return [];
  let entries: string[];
  try {
    entries = readdirSync(cacheDir);
  } catch {
    return [];
  }
  const revisions = entries
    .filter((name) => /^chromium-\d+$/.test(name))
    .sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)));
  const relPaths =
    platform === "win32"
      ? [join("chrome-win64", "chrome.exe"), join("chrome-win", "chrome.exe")]
      : platform === "darwin"
        ? [
            join(
              "chrome-mac-arm64",
              "Google Chrome for Testing.app",
              "Contents",
              "MacOS",
              "Google Chrome for Testing",
            ),
            join(
              "chrome-mac-x64",
              "Google Chrome for Testing.app",
              "Contents",
              "MacOS",
              "Google Chrome for Testing",
            ),
            join("chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
          ]
        : [join("chrome-linux64", "chrome"), join("chrome-linux", "chrome")];
  return revisions.flatMap((name) => relPaths.map((rel) => join(cacheDir, name, rel)));
}

export function findBrowserExecutable(): string {
  const fromEnv = process.env.CHROME_PATH?.trim();
  if (fromEnv) {
    if (!existsSync(fromEnv)) {
      throw new Error(`CHROME_PATH does not exist: ${fromEnv}`);
    }
    if (!isRegularFile(fromEnv)) {
      throw new Error(`CHROME_PATH is not a regular file: ${fromEnv}`);
    }
    if (process.platform !== "win32") {
      try {
        accessSync(fromEnv, constants.X_OK);
      } catch {
        throw new Error(`CHROME_PATH is not executable: ${fromEnv}`);
      }
    }
    return fromEnv;
  }

  const platform = process.platform;
  const home = process.env.HOME || process.env.USERPROFILE || "";
  const customPlaywright = process.env.PLAYWRIGHT_BROWSERS_PATH?.trim();
  const playwrightDirs = [
    ...(customPlaywright && customPlaywright !== "0" ? [customPlaywright] : []),
    platform === "win32"
      ? join(process.env.LOCALAPPDATA ?? "", "ms-playwright")
      : platform === "darwin"
        ? join(home, "Library/Caches/ms-playwright")
        : join(process.env.XDG_CACHE_HOME || join(home, ".cache"), "ms-playwright"),
  ];
  const playwrightCandidates = playwrightDirs.flatMap((dir) =>
    findPlaywrightChromium(dir, platform),
  );
  const osCandidates =
    platform === "win32"
      ? [
          join(
            process.env.PROGRAMFILES ?? "C:\\Program Files",
            "Google/Chrome/Application/chrome.exe",
          ),
          join(
            process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)",
            "Google/Chrome/Application/chrome.exe",
          ),
          join(process.env.LOCALAPPDATA ?? "", "Google/Chrome/Application/chrome.exe"),
          join(
            process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)",
            "Microsoft/Edge/Application/msedge.exe",
          ),
          join(
            process.env.PROGRAMFILES ?? "C:\\Program Files",
            "Microsoft/Edge/Application/msedge.exe",
          ),
        ]
      : platform === "darwin"
        ? [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
          ]
        : ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"];

  for (const path of [...playwrightCandidates, ...osCandidates]) {
    if (path && isRegularFile(path)) return path;
  }
  throw new Error("Chromium or Chrome executable not found (set CHROME_PATH)");
}

function signalProcessGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}

function waitForChildExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      child.off("close", onExit);
      resolve(false);
    }, timeoutMs);
    const onExit = () => {
      clearTimeout(timer);
      child.off("exit", onExit);
      child.off("close", onExit);
      resolve(true);
    };
    child.once("exit", onExit);
    child.once("close", onExit);
  });
}

async function stopProcessTree(child: ChildProcess): Promise<void> {
  if (!child.pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    await waitForChildExit(child, 3_000);
    return;
  }
  const pid = child.pid;
  if (!signalProcessGroup(pid, "SIGTERM")) {
    try {
      child.kill("SIGTERM");
    } catch {
      // すでに終了済み。
    }
  }
  const exited = await waitForChildExit(child, 3_000);
  if (exited && !signalProcessGroup(pid, 0)) return;
  if (!signalProcessGroup(pid, "SIGKILL")) {
    try {
      child.kill("SIGKILL");
    } catch {
      // すでに終了済み。
    }
  }
  await waitForChildExit(child, 2_000);
  for (const deadline = Date.now() + 2_000; signalProcessGroup(pid, 0); await sleep(100)) {
    if (Date.now() >= deadline) break;
  }
}

async function removeProfileDir(profileDir: string): Promise<void> {
  let lastError: unknown;
  for (let i = 0; i < 10; i++) {
    try {
      rmSync(profileDir, { recursive: true, force: true });
      return;
    } catch (error) {
      lastError = error;
      await sleep(100);
    }
  }
  if (existsSync(profileDir)) {
    console.warn(`Failed to remove temporary Chromium profile (${profileDir}):`, lastError);
  }
}

async function waitForWsEndpoint(
  child: ChildProcess,
  executable: string,
  timeoutMs = 15_000,
): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for Chromium DevTools endpoint:\n${buffer}`));
    }, timeoutMs);
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("utf-8");
      const match = buffer.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        cleanup();
        resolve(match[1]);
      }
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      cleanup();
      reject(new Error(`Chromium exited early (code=${code}, signal=${signal}):\n${buffer}`));
    };
    const onError = (error: Error) => {
      cleanup();
      reject(
        new Error(`Failed to launch Chromium (${executable}): ${error.message}`, { cause: error }),
      );
    };
    const cleanup = () => {
      clearTimeout(timer);
      child.stderr?.off("data", onData);
      child.off("exit", onExit);
      child.off("error", onError);
    };
    child.stderr?.on("data", onData);
    child.once("exit", onExit);
    child.once("error", onError);
  });
}

export class CdpBrowser {
  private readonly child: ChildProcess;
  private readonly ws: WebSocket;
  private readonly profileDir: string;
  private nextId = 1;
  private readonly eventListeners = new Map<
    string,
    Set<(method: string, params: Record<string, unknown>) => void>
  >();
  private readonly pending = new Map<
    number,
    {
      resolve: (value: Record<string, unknown>) => void;
      reject: (reason: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  private constructor(child: ChildProcess, ws: WebSocket, profileDir: string) {
    this.child = child;
    this.ws = ws;
    this.profileDir = profileDir;
    child.on("error", (error) => {
      console.warn("Chromium process error:", error.message);
    });
    ws.addEventListener("message", (event) => {
      const payload = JSON.parse(String(event.data)) as CdpResponse;
      if (payload.sessionId && payload.method) {
        for (const listener of this.eventListeners.get(payload.sessionId) ?? []) {
          listener(payload.method, payload.params ?? {});
        }
      }
      if (
        payload.method === "Page.javascriptDialogOpening" &&
        payload.sessionId &&
        payload.params?.type === "beforeunload"
      ) {
        // 未保存のまま遷移・終了しても後続テストを止めないようbeforeunloadを承諾する。
        void this.send(
          "Page.handleJavaScriptDialog",
          { accept: true },
          payload.sessionId,
          2_000,
        ).catch(() => {});
        return;
      }
      if (typeof payload.id !== "number") return;
      const entry = this.pending.get(payload.id);
      if (!entry) return;
      this.pending.delete(payload.id);
      clearTimeout(entry.timer);
      if (payload.error) {
        entry.reject(new Error(`CDP error ${payload.error.code ?? ""}: ${payload.error.message}`));
      } else {
        entry.resolve(payload.result ?? {});
      }
    });
    ws.addEventListener("close", () => {
      for (const [, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error("CDP WebSocket closed"));
      }
      this.pending.clear();
    });
  }

  static async launch({ minimumFontSize }: { minimumFontSize?: number } = {}): Promise<CdpBrowser> {
    const executable = findBrowserExecutable();
    const profileDir = mkdtempSync(join(tmpdir(), "chiptube-cdp-"));
    let child: ChildProcess | null = null;
    try {
      if (minimumFontSize !== undefined) {
        const profile = join(profileDir, "Default");
        mkdirSync(profile);
        writeFileSync(
          join(profile, "Preferences"),
          JSON.stringify({
            webkit: {
              webprefs: { minimum_font_size: minimumFontSize, minimum_logical_font_size: 0 },
            },
          }),
        );
      }
      try {
        child = spawn(
          executable,
          [
            "--headless=new",
            "--remote-debugging-port=0",
            `--user-data-dir=${profileDir}`,
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-background-networking",
            "--disable-default-apps",
            "--disable-extensions",
            "--disable-sync",
            "--disable-translate",
            "--mute-audio",
            `--host-resolver-rules=${HOST_RESOLVER_RULES}`,
            "about:blank",
          ],
          {
            stdio: ["ignore", "ignore", "pipe"],
            detached: process.platform !== "win32",
          },
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Failed to launch Chromium (${executable}): ${message}`, { cause: error });
      }
      const wsUrl = await waitForWsEndpoint(child, executable);
      const ws = new WebSocket(wsUrl);
      await new Promise<void>((resolve, reject) => {
        ws.addEventListener("open", () => resolve(), { once: true });
        ws.addEventListener("error", () => reject(new Error("Failed to open CDP WebSocket")), {
          once: true,
        });
      });
      return new CdpBrowser(child, ws, profileDir);
    } catch (error) {
      if (child) await stopProcessTree(child);
      await removeProfileDir(profileDir);
      throw error;
    }
  }

  async send(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    timeoutMs = 15_000,
  ): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout waiting for ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      const message = sessionId ? { id, method, params, sessionId } : { id, method, params };
      this.ws.send(JSON.stringify(message));
    });
  }

  async grantPermissions(
    origin: string,
    permissions: string[],
    options: { timeoutMs?: number; maxAttempts?: number } = {},
  ): Promise<void> {
    const timeoutMs = options.timeoutMs ?? 2_000;
    const maxAttempts = options.maxAttempts ?? 4;
    // Chromium 159では起動直後のBrowser.grantPermissionsが無応答になることがあるため、短いタイムアウトで再送する。
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await this.send("Browser.grantPermissions", { origin, permissions }, undefined, timeoutMs);
        return;
      } catch (error) {
        const isTimeout =
          error instanceof Error &&
          error.message.startsWith("CDP timeout waiting for Browser.grantPermissions");
        if (!isTimeout || attempt === maxAttempts) throw error;
      }
    }
  }

  onPageEvent(
    sessionId: string,
    listener: (method: string, params: Record<string, unknown>) => void,
  ): () => void {
    const listeners = this.eventListeners.get(sessionId) ?? new Set();
    listeners.add(listener);
    this.eventListeners.set(sessionId, listeners);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.eventListeners.delete(sessionId);
    };
  }

  async openPage(width = 1280, height = 800): Promise<CdpPage> {
    const { targetId } = (await this.send("Target.createTarget", { url: "about:blank" })) as {
      targetId: string;
    };
    const { sessionId } = (await this.send("Target.attachToTarget", {
      targetId,
      flatten: true,
    })) as { sessionId: string };
    const page = new CdpPage(this, targetId, sessionId);
    await page.send("Page.enable");
    await page.send("Runtime.enable");
    await page.send("Network.enable");
    await page.setViewport(width, height);
    return page;
  }

  async close(): Promise<void> {
    try {
      await this.send("Browser.close", {}, undefined, 2_000);
    } catch {
      // 強制終了にフォールバックする。
    }
    this.ws.close();
    await stopProcessTree(this.child);
    await removeProfileDir(this.profileDir);
  }
}

export class CdpPage {
  private readonly browser: CdpBrowser;
  private readonly targetId: string;
  private readonly sessionId: string;

  constructor(browser: CdpBrowser, targetId: string, sessionId: string) {
    this.browser = browser;
    this.targetId = targetId;
    this.sessionId = sessionId;
  }

  send(method: string, params: Record<string, unknown> = {}, timeoutMs?: number) {
    return this.browser.send(method, params, this.sessionId, timeoutMs);
  }

  onEvent(listener: (method: string, params: Record<string, unknown>) => void): () => void {
    return this.browser.onPageEvent(this.sessionId, listener);
  }

  async close(): Promise<void> {
    await this.browser.send("Target.closeTarget", { targetId: this.targetId }).catch(() => {});
  }

  async setViewport(width: number, height: number, mobile = false): Promise<void> {
    await this.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile,
    });
  }

  async setTouchEmulation(enabled: boolean): Promise<void> {
    await this.send(
      "Emulation.setTouchEmulationEnabled",
      enabled ? { enabled: true, maxTouchPoints: 5 } : { enabled: false },
    );
  }

  async clearViewport(): Promise<void> {
    await this.send("Emulation.clearDeviceMetricsOverride");
  }

  async eval<T>(expression: string): Promise<T> {
    const response = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    const details = response.exceptionDetails as
      | { text?: string; exception?: { description?: string } }
      | undefined;
    if (details) {
      throw new Error(details.exception?.description || details.text || "Evaluation failed");
    }
    const result = response.result as { value?: T } | undefined;
    return result?.value as T;
  }

  async waitFor<T>(expression: string, label: string, timeoutMs = 10_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const value = await this.eval<T>(expression);
      if (value) return value;
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for: ${label}`);
      }
      await sleep(25);
    }
  }

  async goto(url: string, timeoutMs = 15_000): Promise<void> {
    const target = assertLocalBrowserUrl(url);
    await this.send("Page.navigate", { url: target.href });
    await this.waitFor(
      `document.readyState === "complete" && location.pathname === ${JSON.stringify(target.pathname)} && location.search === ${JSON.stringify(target.search)}`,
      `navigation to ${target.pathname}${target.search}`,
      timeoutMs,
    );
    await this.raf(2);
  }

  async raf(count = 2): Promise<void> {
    await this.eval(
      `new Promise((resolve) => {
        let left = ${Math.max(1, count)};
        const step = () => (--left <= 0 ? resolve(true) : requestAnimationFrame(step));
        requestAnimationFrame(step);
      })`,
    );
  }

  private keyPayload(key: string, options: KeyEventOptions = {}) {
    const def = KEY_DEFS[key];
    const code = options.code ?? def?.code ?? "";
    const keyCode = options.keyCode ?? def?.keyCode ?? 0;
    const modifiers = options.shift ? 8 : 0;
    const base: Record<string, unknown> = {
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
      modifiers,
      autoRepeat: Boolean(options.repeat),
    };
    const text = options.text ?? def?.text;
    if (text && !options.shift) base.text = text;
    return base;
  }

  async keyDown(key: string, options: KeyEventOptions = {}): Promise<void> {
    const payload = this.keyPayload(key, options);
    await this.send("Input.dispatchKeyEvent", {
      type: payload.text ? "keyDown" : "rawKeyDown",
      ...payload,
    });
  }

  async keyUp(key: string, options: KeyEventOptions = {}): Promise<void> {
    await this.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      ...this.keyPayload(key, options),
    });
  }

  async pressKey(key: string, options: KeyEventOptions = {}): Promise<void> {
    await this.keyDown(key, options);
    await this.keyUp(key, options);
  }

  async insertText(text: string): Promise<void> {
    await this.send("Input.insertText", { text });
  }

  async clickAt(x: number, y: number): Promise<void> {
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await this.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
  }

  async tapAt(x: number, y: number, options: TouchPointOptions = {}): Promise<void> {
    const point: Record<string, unknown> = { x, y };
    if (options.radiusX !== undefined) point.radiusX = options.radiusX;
    if (options.radiusY !== undefined) point.radiusY = options.radiusY;
    await this.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [point],
    });
    await this.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
  }

  async getCookies(urls: string[]): Promise<Array<{ name: string; value: string }>> {
    const result = (await this.send("Network.getCookies", { urls })) as {
      cookies?: Array<{ name: string; value: string }>;
    };
    return result.cookies ?? [];
  }

  async assertActiveElement(selector: string, label: string): Promise<void> {
    const result = await this.eval<{ matches: boolean; active: string }>(
      `(() => {
        const el = document.activeElement;
        const target = document.querySelector(${JSON.stringify(selector)});
        return {
          matches: Boolean(el && target && el === target),
          active: el ? el.tagName + (el.id ? "#" + el.id : "") + (el.className ? "." + String(el.className).trim().replace(/\\s+/g, ".") : "") : "null",
        };
      })()`,
    );
    assert.ok(result.matches, `${label}: expected activeElement ${selector}, got ${result.active}`);
  }
}
