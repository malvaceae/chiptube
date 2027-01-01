import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertLocalBrowserUrl, CdpBrowser, type CdpPage } from "./cdp";

interface FontProbe {
  selector: string;
  text: RegExp;
  family: string;
  platformFamilies?: readonly string[];
  fallbackGlyphs?: number;
}

interface FontScenario {
  path: string;
  locale: "en" | "ja";
  probes: FontProbe[];
}

interface PlatformFont {
  familyName: string;
  postScriptName: string;
  isCustomFont: boolean;
  glyphCount: number;
}

interface FontRequest {
  requestId: string;
  url: string;
  status: number;
  mimeType: string;
}

interface LoadedFace {
  fontFamily: string;
  platformFontFamily: string;
  src: string;
}

export const fontScenarios: FontScenario[] = [
  {
    path: "/",
    locale: "en",
    probes: [
      { selector: ".gotoStudio", text: /^Studio$/, family: "Inter" },
      { selector: ".logo span", text: /^ChipTube$/, family: "JetBrains Mono" },
    ],
  },
  {
    path: "/",
    locale: "ja",
    probes: [
      {
        selector: ".sort button:last-child",
        text: /^人気$/,
        family: "IBM Plex Sans JP",
        platformFamilies: ["IBM Plex Sans JP", "IBM Plex Sans JP SemiBold"],
      },
    ],
  },
  {
    path: "/studio",
    locale: "en",
    probes: [{ selector: ".rulerBar b", text: /^\d+$/, family: "JetBrains Mono" }],
  },
];

function digest(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

function trustedFonts(directory: string | undefined) {
  if (!directory) return undefined;
  const fonts = new Map<string, string>();
  for (const file of readdirSync(directory)) {
    if (!file.endsWith(".woff2")) continue;
    const bytes: Buffer = readFileSync(join(directory, file));
    assert.equal(bytes.subarray(0, 4).toString(), "wOF2", `Invalid cached WOFF2: ${file}`);
    fonts.set(digest(bytes), file);
  }
  assert.ok(fonts.size, "FONT_TRUSTED_MEDIA contains no WOFF2 files");
  return fonts;
}

async function sample(page: CdpPage, probes: FontProbe[]) {
  const { root } = (await page.send("DOM.getDocument", { depth: 0 })) as {
    root: { nodeId: number };
  };
  const state = await page.eval<{ ms: number; status: string }>(
    "({ ms: performance.now(), status: document.fonts.status })",
  );
  const rows = await Promise.all(
    probes.map(async (probe) => {
      const selector = JSON.stringify(probe.selector);
      const text = await page.eval<string | null>(
        `document.querySelector(${selector})?.textContent?.trim() ?? null`,
      );
      const { nodeId } = (await page.send("DOM.querySelector", {
        nodeId: root.nodeId,
        selector: probe.selector,
      })) as { nodeId: number };
      const { fonts } = nodeId
        ? ((await page.send("CSS.getPlatformFontsForNode", { nodeId })) as {
            fonts: PlatformFont[];
          })
        : { fonts: [] };
      return { selector: probe.selector, expected: probe.family, text, fonts };
    }),
  );
  return { ...state, rows };
}

async function inspectFont(
  page: CdpPage,
  request: FontRequest,
  origin: string,
  trusted: Map<string, string> | undefined,
) {
  const { requestId, ...response } = request;
  try {
    assert.equal(new URL(response.url).origin, origin, "font response must be same-origin");
    assert.equal(response.status, 200, "font HTTP status");
    const { base64Encoded, body } = (await page.send("Network.getResponseBody", {
      requestId,
    })) as { base64Encoded: boolean; body: string };
    const bytes = Buffer.from(body, base64Encoded ? "base64" : "utf8");
    const magic = bytes.subarray(0, 4).toString();
    const source = trusted?.get(digest(bytes));
    const detail = { ...response, bytes: bytes.length, magic, source };
    if (magic !== "wOF2") return { ...detail, error: "invalid WOFF2 signature" };
    const decoded = await page.eval<string>(`(async () => {
      try {
        const bytes = Uint8Array.from(atob(${JSON.stringify(bytes.toString("base64"))}), c => c.charCodeAt(0));
        return (await new FontFace("FontVerification", bytes).load()).status;
      } catch {
        return "error";
      }
    })()`);
    const error =
      decoded !== "loaded"
        ? "Chromium could not decode WOFF2"
        : trusted && !source
          ? "WOFF2 does not match the trusted cache"
          : undefined;
    return { ...detail, decoded, error };
  } catch (error) {
    return { ...response, error: String(error) };
  }
}

async function inspect(url: URL, scenario: FontScenario, trusted: Map<string, string> | undefined) {
  // ブラウザごとにプロファイルを作り、前の画面のフォントキャッシュを引き継がない。
  const browser = await CdpBrowser.launch();
  try {
    const page = await browser.openPage();
    const origin = url.origin;
    const requests: FontRequest[] = [];
    const requestUrls = new Map<string, string>();
    const failures: string[] = [];
    const canceled: string[] = [];
    const usedFaces: LoadedFace[] = [];
    const unsubscribe = page.onEvent((method, params) => {
      if (method === "CSS.fontsUpdated" && params.font) usedFaces.push(params.font as LoadedFace);
      if (method === "Fetch.requestPaused") {
        const requested = (params.request as { url: string }).url;
        const local = new URL(requested).origin === origin;
        if (!local) failures.push(`blocked cross-origin font: ${requested}`);
        void page
          .send(
            local ? "Fetch.continueRequest" : "Fetch.failRequest",
            local
              ? { requestId: params.requestId }
              : { requestId: params.requestId, errorReason: "BlockedByClient" },
          )
          .catch((error: unknown) => failures.push(String(error)));
      }
      const id = String(params.requestId);
      if (method === "Network.requestWillBeSent") {
        requestUrls.set(id, (params.request as { url: string }).url);
      }
      if (params.type !== "Font") return;
      const requestUrl = requestUrls.get(id);
      // Next.jsの開発ツール用フォントはアプリの検証対象から外す。
      if (requestUrl && new URL(requestUrl).pathname.startsWith("/__nextjs_font/")) return;
      if (method === "Network.responseReceived") {
        const response = params.response as Omit<FontRequest, "requestId">;
        requests.push({
          requestId: id,
          url: response.url,
          status: response.status,
          mimeType: response.mimeType,
        });
      }
      if (method === "Network.loadingFailed") {
        const message = `${requestUrl ?? id}: ${params.errorText}`;
        (params.canceled ? canceled : failures).push(message);
      }
    });
    let phase = "CDP setup";
    try {
      await page.send("DOM.enable");
      await page.send("CSS.enable");
      await page.send("Network.setCacheDisabled", { cacheDisabled: true });
      await page.send("Network.setBypassServiceWorker", { bypass: true });
      await page.send("Fetch.enable", { patterns: [{ resourceType: "Font" }] });
      const { success } = await page.send("Network.setCookie", {
        url: url.origin,
        name: "chiptube-display",
        value: `${scenario.locale}.light.light`,
      });
      assert.equal(success, true, "display cookie");
      await page.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `
          globalThis.fontVerificationEvents = [];
          for (const type of ["loading", "loadingdone", "loadingerror"]) {
            document.fonts.addEventListener(type, event => {
              globalThis.fontVerificationEvents.push({
                type, ms: performance.now(), faces: event.fontfaces.map(face => face.family)
              });
            });
          }
        `,
      });

      phase = "navigation";
      const navigation = await page.send("Page.navigate", { url: url.href }, 45_000);
      assert.equal(navigation.errorText, undefined, "font verification navigation");
      await page.waitFor(
        `location.href === ${JSON.stringify(url.href)} && document.readyState !== "loading"`,
        `DOM for ${url.pathname}`,
        45_000,
      );
      phase = "early sample";
      const early = await sample(page, scenario.probes);
      phase = "font settlement";
      await page.waitFor(
        `document.readyState === "complete" &&
          document.documentElement.lang === ${JSON.stringify(scenario.locale)} &&
          ${JSON.stringify(scenario.probes.map(({ selector }) => selector))}
            .every(selector => document.querySelector(selector)?.getClientRects().length)`,
        `visible font probes on ${url.pathname} (${scenario.locale})`,
        25_000,
      );
      // FontFaceSet.readyはスタイルとレイアウトに必要なフォントを待つ。
      await page.eval(`
        void (globalThis.fontVerificationReady = false);
        void document.fonts.ready.then(() => { globalThis.fontVerificationReady = true; });
      `);
      await page.waitFor(
        'globalThis.fontVerificationReady && document.fonts.status === "loaded"',
        "document fonts",
      );
      phase = "settled sample";
      const settled = await sample(page, scenario.probes);
      const faces = await page.eval<Array<{ family: string; status: string }>>(
        "[...document.fonts].map(({family, status}) => ({family, status}))",
      );
      const events = await page.eval<unknown[]>("globalThis.fontVerificationEvents");
      const loaded = usedFaces.slice();
      const assets = await Promise.all(
        requests.map((request) => inspectFont(page, request, url.origin, trusted)),
      );
      const verifiedUrls = new Set(assets.filter((asset) => !asset.error).map(({ url }) => url));
      const errors = [...failures];
      if (!assets.length) errors.push("no font responses observed");
      for (const asset of assets) {
        if (asset.error) errors.push(`${asset.url}: ${asset.error}`);
      }
      if (settled.status !== "loaded") errors.push("document fonts still loading");
      for (const face of faces) {
        if (face.status === "error") errors.push(`document font failed: ${face.family}`);
      }
      for (const [index, row] of settled.rows.entries()) {
        const probe = scenario.probes[index];
        const platformFamilies = probe.platformFamilies ?? [probe.family];
        const expected = row.fonts.filter(
          (font) =>
            font.isCustomFont &&
            platformFamilies.includes(font.familyName) &&
            loaded.some(
              (face) =>
                face.fontFamily === probe.family &&
                face.platformFontFamily === font.familyName &&
                verifiedUrls.has(face.src),
            ),
        );
        const otherGlyphs = row.fonts
          .filter((font) => !expected.includes(font))
          .reduce((count, font) => count + font.glyphCount, 0);
        if (
          !row.text ||
          !probe.text.test(row.text) ||
          !expected.some(({ glyphCount }) => glyphCount > 0) ||
          otherGlyphs !== (probe.fallbackGlyphs ?? 0)
        ) {
          errors.push(
            `${row.selector}: expected rendered ${probe.family} for ${probe.text}; got ${JSON.stringify(row)}`,
          );
        }
      }
      return {
        path: scenario.path,
        locale: scenario.locale,
        early,
        settled,
        faces,
        usedFaces: loaded,
        events,
        assets,
        canceled,
        errors,
      };
    } catch (error) {
      throw new Error(`${scenario.path} (${scenario.locale}): ${phase}`, { cause: error });
    } finally {
      unsubscribe();
    }
  } finally {
    await browser.close();
  }
}

export async function verifyBrowserFonts(baseUrl: string, scenarios = fontScenarios) {
  const origin = assertLocalBrowserUrl(baseUrl).origin;
  const trusted = trustedFonts(process.env.FONT_TRUSTED_MEDIA);
  const results = [];
  for (const scenario of scenarios) {
    const url = new URL(scenario.path, origin);
    assert.equal(url.origin, origin, "font scenario must start on the test origin");
    results.push(await inspect(url, scenario, trusted));
    if (process.env.FONT_REPORT_PATH) {
      writeFileSync(process.env.FONT_REPORT_PATH, JSON.stringify(results, null, 2) + "\n");
    }
  }
  const errors = results.flatMap(({ path, locale, errors }) =>
    errors.map((error) => `${path} (${locale}): ${error}`),
  );
  assert.deepEqual(errors, [], "browser font verification");
}
