import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { assertLocalBrowserUrl, CdpBrowser, type CdpPage } from "./cdp";

export interface FontProbe {
  selector: string;
  text: RegExp;
  weight: number;
  faces: { family: string; postScript: string; characters?: RegExp; glyphCount?: number }[];
  disclosureMarker?: { postScript: string; glyphCount: number };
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

interface FontDeclaration {
  fontFamily: string;
  fontWeight: string;
  fontStyle: string;
  unicodeRange: string;
}

interface LoadedFace extends FontDeclaration {
  platformFontFamily: string;
  src: string;
}

const plex = "IBM Plex Sans JP";
const mono = "JetBrains Mono";
const appFamilies = ["Inter", plex, mono];

export function isTransparentColor(value: string) {
  if (value === "transparent") return true;
  const alpha =
    value.match(/^(?:rgba|hsla)\([^,]+,[^,]+,[^,]+,\s*([^\s)]+)\s*\)$/i)?.[1] ??
    value.match(/\/\s*([^\s/)]+)\s*\)$/)?.[1];
  return alpha !== undefined && /^0(?:\.0+)?%?$/.test(alpha);
}

export const fontScenarios: FontScenario[] = [
  {
    path: "/",
    locale: "en",
    probes: [
      {
        selector: ".gotoStudio",
        text: /^Studio$/,
        weight: 600,
        faces: [{ family: "Inter", postScript: "Inter-SemiBold" }],
      },
    ],
  },
  {
    path: "/",
    locale: "ja",
    probes: [
      {
        selector: ".sort button:last-child",
        text: /^人気$/,
        weight: 600,
        faces: [{ family: plex, postScript: "IBMPlexSansJP-SemiBold" }],
      },
      {
        selector: ".feedAbout p",
        text: /^ChipTubeでは、ブラウザでMIDI作品を/,
        weight: 400,
        faces: [
          { family: "Inter", postScript: "Inter", characters: /[!-~]/u },
          { family: plex, postScript: "IBMPlexSansJP-Regular", characters: /[^!-~]/u },
        ],
      },
    ],
  },
  {
    path: "/studio",
    locale: "en",
    probes: [
      {
        selector: ".rulerBar b",
        text: /^\d+$/,
        weight: 600,
        faces: [{ family: mono, postScript: "JetBrains-Mono-Medium" }],
      },
    ],
  },
];

function digest(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

function unicodeIntervals(range: string): [number, number][] {
  return range.split(",").map((entry) => {
    const [first, last = first] = entry.trim().slice(2).split("-");
    return [
      Number.parseInt(first.replaceAll("?", "0"), 16),
      Number.parseInt(last.replaceAll("?", "F"), 16),
    ];
  });
}

function faceKey(family: string, weight: string, style: string, range: string) {
  // CSSの圧縮でU+0-FFがU+??になるため、数値の範囲で比較する。
  const normalizedRange = unicodeIntervals(range).sort(([a, b], [c, d]) => a - c || b - d);
  return JSON.stringify([
    family.replace(/^['"]|['"]$/g, ""),
    weight.trim().replaceAll(/\s+/g, " "),
    style,
    normalizedRange,
  ]);
}

export function trustedFonts(directory: string | undefined, cssPath: string | undefined) {
  assert.ok(
    directory && cssPath && directory.trim() && cssPath.trim(),
    "Font certification requires FONT_TRUSTED_MEDIA and FONT_TRUSTED_CSS (see README)",
  );
  const fonts = new Map<string, string>();
  const hashes = new Map<string, string>();
  for (const file of readdirSync(directory)) {
    if (!file.endsWith(".woff2")) continue;
    const bytes: Buffer = readFileSync(join(directory, file));
    assert.equal(bytes.subarray(0, 4).toString(), "wOF2", `Invalid cached WOFF2: ${file}`);
    const hash = digest(bytes);
    hashes.set(file, hash);
    fonts.set(hash, file);
  }
  assert.ok(fonts.size, "FONT_TRUSTED_MEDIA contains no WOFF2 files");
  const faces = new Map<string, string>();
  const declarations: FontDeclaration[] = [];
  const sheets = statSync(cssPath).isDirectory()
    ? readdirSync(cssPath)
        .filter((file) => file.endsWith(".css"))
        .map((file) => join(cssPath, file))
    : [cssPath];
  const css = sheets.map((file) => readFileSync(file, "utf8")).join("\n");
  const families = new Set<string>();
  for (const [, body] of css.matchAll(/@font-face\s*\{([^}]+)\}/g)) {
    const value = (name: string) =>
      body.match(new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`))?.[1].trim();
    const family = value("font-family")?.replace(/^['"]|['"]$/g, "");
    if (!family || !appFamilies.includes(family)) continue;
    const src = value("src")?.match(/^url\(\s*['"]?([^'")]+\.woff2)['"]?\s*\)/)?.[1];
    const weight = value("font-weight");
    const range = value("unicode-range") ?? "U+0-10FFFF";
    assert.ok(src && weight, `Trusted CSS is missing a WOFF2 source or weight for ${family}`);
    const hash = hashes.get(basename(src));
    assert.ok(hash, `Trusted CSS source is missing from FONT_TRUSTED_MEDIA: ${basename(src)}`);
    const style = value("font-style") ?? "normal";
    const key = faceKey(family, weight, style, range);
    declarations.push({
      fontFamily: family,
      fontWeight: weight,
      fontStyle: style,
      unicodeRange: range,
    });
    assert.ok(!faces.has(key) || faces.get(key) === hash, `Conflicting trusted faces: ${key}`);
    faces.set(key, hash);
    families.add(family);
  }
  assert.ok(
    appFamilies.every((family) => families.has(family)),
    "FONT_TRUSTED_CSS must contain WOFF2 faces for Inter, IBM Plex Sans JP and JetBrains Mono",
  );
  return { fonts, faces, declarations };
}

const fontState =
  "({ ms: performance.now(), status: document.fonts.status, generation: globalThis.fontVerificationEvents.length })";
type FontState = { ms: number; status: string; generation: number };

export async function sampleFontProbes(page: CdpPage, probes: FontProbe[], inViewport = false) {
  const { root } = (await page.send("DOM.getDocument", { depth: 0 })) as {
    root: { nodeId: number };
  };
  const state = await page.eval<FontState>(fontState);
  const rows = await Promise.all(
    probes.map(async (probe) => {
      const selector = JSON.stringify(probe.selector);
      const appearance = await page.eval<{
        text: string | null;
        visible: boolean;
        weight: number;
        disclosureMarker?: boolean;
      }>(
        String.raw`(() => {
          const node = document.querySelector(${selector});
          if (!node) return { text: null, visible: false, weight: 0 };
          const transparent = (${isTransparentColor.toString()});
          const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
          let visible = false;
          for (let text = walker.nextNode(); text; text = walker.nextNode()) {
            if (!text.nodeValue.trim()) continue;
            const owner = text.parentElement;
            const style = getComputedStyle(owner);
            const range = new Range();
            range.selectNodeContents(text);
            visible = owner.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
              [...range.getClientRects()].some(rect => rect.width > 0 && rect.height > 0) &&
              !transparent(style.webkitTextFillColor || style.color);
            if (${inViewport}) {
              visible &&= [...range.getClientRects()].some(rect => {
                let left = Math.max(0, rect.left), top = Math.max(0, rect.top);
                let right = Math.min(innerWidth, rect.right), bottom = Math.min(innerHeight, rect.bottom);
                for (let el = owner; el; el = el.parentElement) {
                  const css = getComputedStyle(el), box = el.getBoundingClientRect();
                  const inset = css.clipPath.match(/^inset\(([^)]+)\)$/)?.[1].split(/\s+/);
                  if (inset?.every(value => /^[\d.]+%$/.test(value))) {
                    const [a, b = a, c = a, d = b] = inset.map(parseFloat);
                    left = Math.max(left, box.left + box.width * d / 100);
                    right = Math.min(right, box.right - box.width * b / 100);
                    top = Math.max(top, box.top + box.height * a / 100);
                    bottom = Math.min(bottom, box.bottom - box.height * c / 100);
                  }
                  if (css.overflowX !== "visible" && css.display !== "inline") {
                    left = Math.max(left, box.left);
                    right = Math.min(right, box.right);
                  }
                  if (css.overflowY !== "visible" && css.display !== "inline") {
                    top = Math.max(top, box.top);
                    bottom = Math.min(bottom, box.bottom);
                  }
                  // トップレイヤーのモーダルには外側の祖先のクリッピングが適用されない。
                  if (el.matches(":modal")) break;
                }
                if (right <= left || bottom <= top) return false;
                return [0.25, 0.5, 0.75].some(fraction => {
                  const hit = document.elementFromPoint(left + (right - left) * fraction, (top + bottom) / 2);
                  return hit && (owner.contains(hit) || hit.contains(owner));
                });
              });
            }
            for (let el = owner; visible && el; el = el.parentElement) {
              if (/opacity\(0(?:\.0+)?%?\)/.test(getComputedStyle(el).filter)) visible = false;
            }
            if (!visible) break;
          }
          const style = getComputedStyle(node);
          return {
            text: node.textContent?.trim() ?? null,
            visible,
            weight: Number(style.fontWeight),
            disclosureMarker: node.matches("details > summary") && style.display === "list-item" &&
              /^(disclosure-closed|disclosure-open)$/.test(style.listStyleType) &&
              getComputedStyle(node, "::marker").content === "normal",
          };
        })()`,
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
      return { selector: probe.selector, ...appearance, fonts };
    }),
  );
  return { ...state, rows };
}

export async function sampleStableFonts<T extends Pick<FontState, "status" | "generation">>(
  wait: () => Promise<void>,
  sample: () => Promise<T>,
  state: () => Promise<Pick<FontState, "status" | "generation">>,
) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await wait();
    const snapshot = await sample();
    const after = await state();
    if (
      snapshot.status === "loaded" &&
      after.status === "loaded" &&
      after.generation === snapshot.generation
    )
      return snapshot;
  }
  throw new Error("Font loading changed during all three settled samples");
}

function covers(range: string, character: string) {
  const codePoint = character.codePointAt(0)!;
  return unicodeIntervals(range).some(([first, last]) => codePoint >= first && codePoint <= last);
}

function weightRange(weight: string) {
  const [min, max = min] = weight.trim().split(/\s+/).map(Number);
  return { min, max };
}

export function matchingFontWeight(requested: number, weights: string[]) {
  let best: number | undefined;
  let rank = Infinity;
  for (const weight of weights) {
    const { min, max } = weightRange(weight);
    const candidate = Math.max(min, Math.min(max, requested));
    const distance = Math.abs(candidate - requested);
    // 400 ~ 500では500までの上側、下側、500を超える上側の順に探す。
    const order =
      requested < 400
        ? Number(candidate > requested)
        : requested > 500
          ? Number(candidate < requested)
          : candidate < requested
            ? 1
            : candidate > 500
              ? 2
              : 0;
    const score = order * 1000 + distance;
    if (score < rank) {
      best = candidate;
      rank = score;
    }
  }
  return best;
}

const decodeFamilyPrefix = "FontVerification-";

function decodeFamilyName(requestId: string) {
  return decodeFamilyPrefix + Buffer.from(requestId).toString("hex");
}

interface StylesheetFace extends FontDeclaration {
  src: string | null;
}

const fontDeclarations = `[...document.fonts].map(({family, weight, style, unicodeRange, status, stretch}) => ({
  fontFamily: family.replace(/^['"]|['"]$/g, ""), fontWeight: weight, fontStyle: style,
  unicodeRange, status, stretch
}))`;
type BrowserFace = FontDeclaration & { status: string; stretch: string };

async function stylesheetFaces(page: CdpPage) {
  return page.eval<{ rules: StylesheetFace[]; declarations: BrowserFace[] }>(String.raw`(() => {
    const faces = [], seen = new Set();
    function scan(rules, base) {
      for (const rule of rules) {
        if (rule instanceof CSSFontFaceRule) {
          const value = (name, fallback) => rule.style.getPropertyValue(name).trim() || fallback;
          if (value("font-stretch", "normal") !== "normal") continue;
          const src = value("src", "");
          const match = src.match(/^url\((?:"([^"]+)"|'([^']+)'|([^"'()\s]+))\)(?:\s+format\((?:"woff2"|'woff2'|woff2)\))?$/i);
          faces.push({
            fontFamily: value("font-family", "").replace(/^['"]|['"]$/g, ""),
            fontWeight: value("font-weight", "normal"),
            fontStyle: value("font-style", "normal"),
            unicodeRange: value("unicode-range", "U+0-10FFFF"),
            src: match ? new URL(match[1] ?? match[2] ?? match[3], base).href : null,
          });
        } else if (rule instanceof CSSImportRule) {
          if (rule.supportsText && !CSS.supports(rule.supportsText)) continue;
          scanSheet(rule.styleSheet);
        } else if (rule instanceof CSSMediaRule) {
          if (matchMedia(rule.conditionText).matches) scan(rule.cssRules, base);
        } else if (rule instanceof CSSSupportsRule) {
          if (CSS.supports(rule.conditionText)) scan(rule.cssRules, base);
        } else if (rule instanceof CSSLayerBlockRule) {
          scan(rule.cssRules, base);
        } else if (rule instanceof CSSGroupingRule) {
          if ([...rule.cssRules].some(child => child instanceof CSSFontFaceRule || child instanceof CSSGroupingRule)) {
            throw new Error("Unsupported conditional font declaration");
          }
        }
      }
    }
    function scanSheet(sheet) {
      if (!sheet || seen.has(sheet) || sheet.disabled) return;
      if (sheet.media.mediaText && !matchMedia(sheet.media.mediaText).matches) return;
      seen.add(sheet);
      scan(sheet.cssRules, sheet.href ?? document.baseURI);
    }
    try {
      for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) scanSheet(sheet);
      return { rules: faces, declarations: ${fontDeclarations} };
    } catch {
      return { rules: [], declarations: [] };
    }
  })()`);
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
    const hash = digest(bytes);
    const source = trusted?.get(hash);
    const detail = { ...response, bytes: bytes.length, magic, source, hash };
    if (magic !== "wOF2") return { ...detail, error: "invalid WOFF2 signature" };
    const decoded = await page.eval<string>(`(async () => {
      try {
        const bytes = Uint8Array.from(atob(${JSON.stringify(bytes.toString("base64"))}), c => c.charCodeAt(0));
        return (await new FontFace(${JSON.stringify(decodeFamilyName(requestId))}, bytes).load()).status;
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

export async function watchBrowserFonts(
  page: CdpPage,
  origin: string,
  trusted: ReturnType<typeof trustedFonts> | undefined,
) {
  let generation = 0;
  const pending = new Set<string>();
  const inspected = new Map<string, ReturnType<typeof inspectFont>>();
  const requests: FontRequest[] = [];
  const requestUrls = new Map<string, string>();
  const failures: string[] = [];
  const canceled: string[] = [];
  const usedFaces: LoadedFace[] = [];
  const decodedFamilies = new Map<string, string>();
  const unsubscribe = page.onEvent((method, params) => {
    if (method === "CSS.fontsUpdated") {
      const face = params.font as LoadedFace | undefined;
      if (face?.fontFamily.startsWith(decodeFamilyPrefix)) {
        decodedFamilies.set(face.fontFamily, face.platformFontFamily);
        return;
      }
      generation++;
      if (face) usedFaces.push(face);
    }
    if (
      method === "CSS.styleSheetAdded" ||
      method === "CSS.styleSheetChanged" ||
      method === "CSS.styleSheetRemoved"
    )
      generation++;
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

    const requestUrl = requestUrls.get(id);
    // Next.jsの開発ツール用フォントはアプリの検証対象から外す。
    if (requestUrl && new URL(requestUrl).pathname.startsWith("/__nextjs_font/")) return;
    if (method === "Network.requestWillBeSent" && params.type === "Font") {
      pending.add(id);
      generation++;
    }
    if (method === "Network.loadingFinished" && pending.delete(id)) generation++;
    if (params.type !== "Font") return;
    if (method === "Network.responseReceived") {
      pending.add(id);
      generation++;
      const response = params.response as Omit<FontRequest, "requestId">;
      requests.push({
        requestId: id,
        url: response.url,
        status: response.status,
        mimeType: response.mimeType,
      });
    }
    if (method === "Network.loadingFailed") {
      pending.delete(id);
      generation++;
      const message = `${requestUrl ?? id}: ${params.errorText}`;
      (params.canceled ? canceled : failures).push(message);
    }
  });
  await page.send("DOM.enable");
  await page.send("CSS.enable");
  await page.send("Network.setCacheDisabled", { cacheDisabled: true });
  await page.send("Network.setBypassServiceWorker", { bypass: true });
  await page.send("Fetch.enable", { patterns: [{ resourceType: "Font" }] });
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

  return {
    close: unsubscribe,
    state: () => ({ generation, pending: pending.size }),
    async verify(probes: FontProbe[], snapshot: Awaited<ReturnType<typeof sampleFontProbes>>) {
      const declarations = await page.eval<BrowserFace[]>(fontDeclarations);
      const faces = declarations.map(({ fontFamily, status }) => ({ family: fontFamily, status }));
      const events = await page.eval<unknown[]>("globalThis.fontVerificationEvents");
      const loaded = usedFaces.slice();
      const assets = await Promise.all(
        requests.map((request) => {
          let result = inspected.get(request.requestId);
          if (!result) {
            result = inspectFont(page, request, origin, trusted?.fonts);
            inspected.set(request.requestId, result);
          }
          return result;
        }),
      );
      const verified = new Map<string, string>();
      for (const asset of assets) {
        if (!asset.error && "hash" in asset && typeof asset.hash === "string") {
          verified.set(asset.url, asset.hash);
        }
      }
      const errors = [...failures];
      if (!assets.length) errors.push("no font responses observed");
      for (const asset of assets) {
        if (asset.error) errors.push(`${asset.url}: ${asset.error}`);
      }
      const appFaces = loaded.filter((face) => appFamilies.includes(face.fontFamily));
      const boundFaces = appFaces.filter((face) => {
        const hash = verified.get(face.src);
        if (!hash) {
          errors.push(
            `loaded face has no verified source: ${face.fontFamily} ${face.fontWeight} at ${face.src}`,
          );
          return false;
        }
        if (!trusted) return true;
        const key = faceKey(face.fontFamily, face.fontWeight, face.fontStyle, face.unicodeRange);
        if (trusted.faces.get(key) === hash) return true;
        errors.push(`trusted face source mismatch: ${key} at ${face.src}`);
        return false;
      });
      // CDPの通知に含まれない書体も、一意のCSS宣言と検証済みの配信元で照合する。
      const cssBindings: LoadedFace[] = [];
      let cssDeclarations: BrowserFace[] = [];
      if (trusted) {
        const keyOf = (face: FontDeclaration) =>
          faceKey(face.fontFamily, face.fontWeight, face.fontStyle, face.unicodeRange);
        const observed = new Set(appFaces.map(keyOf));
        const isUnobserved = (face: BrowserFace) =>
          face.status === "loaded" &&
          face.stretch === "normal" &&
          appFamilies.includes(face.fontFamily) &&
          !observed.has(keyOf(face));
        if (declarations.some(isUnobserved)) {
          const css = await stylesheetFaces(page);
          cssDeclarations = css.declarations;
          for (const face of cssDeclarations.filter(isUnobserved)) {
            const key = keyOf(face);
            if (cssDeclarations.filter((candidate) => keyOf(candidate) === key).length !== 1)
              continue;
            const rules = css.rules.filter((candidate) => keyOf(candidate) === key);
            const src = rules.length === 1 ? rules[0].src : null;
            const hash = src && verified.get(src);
            if (!src || !hash || trusted.faces.get(key) !== hash) continue;
            const request = requests.find(({ url }) => url === src);
            const platformFontFamily =
              request && decodedFamilies.get(decodeFamilyName(request.requestId));
            if (!platformFontFamily) continue;
            const { fontFamily, fontWeight, fontStyle, unicodeRange } = face;
            cssBindings.push({
              fontFamily,
              fontWeight,
              fontStyle,
              unicodeRange,
              src,
              platformFontFamily,
            });
          }
        }
      }
      boundFaces.push(...cssBindings);
      for (const face of faces) {
        if (face.status === "error") errors.push(`document font failed: ${face.family}`);
      }
      for (const [index, row] of snapshot.rows.entries()) {
        const probe = probes[index];
        if (!row.visible) errors.push(`${row.selector}: probe text is hidden`);
        if (row.weight !== probe.weight)
          errors.push(`${row.selector}: expected CSS weight ${probe.weight}, got ${row.weight}`);
        const seen = new Set<PlatformFont>();
        const allFacesMatch = probe.faces
          .map((expected) => {
            const rendered = row.fonts.filter(
              (font) =>
                font.isCustomFont &&
                font.glyphCount > 0 &&
                font.postScriptName === expected.postScript,
            );
            for (const font of rendered) seen.add(font);
            const isExpectedFamily = (face: FontDeclaration) =>
              face.fontFamily === expected.family && face.fontStyle === "normal";
            const declared = (trusted?.declarations ?? declarations).filter(isExpectedFamily);
            const sources = boundFaces.filter(
              (face) =>
                isExpectedFamily(face) &&
                rendered.some((font) => font.familyName === face.platformFontFamily),
            );
            const characters = [...(row.text ?? "")].filter(
              (character) =>
                !/\s/u.test(character) &&
                (!expected.characters || expected.characters.test(character)),
            );
            const missing = [...new Set(characters)].flatMap((character) => {
              const weight = matchingFontWeight(
                probe.weight,
                declared
                  .filter((face) => covers(face.unicodeRange, character))
                  .map((face) => face.fontWeight),
              );
              const hasBoundSource =
                weight !== undefined &&
                sources.some((face) => {
                  const { min, max } = weightRange(face.fontWeight);
                  if (weight < min || weight > max || !covers(face.unicodeRange, character)) {
                    return false;
                  }
                  if (!cssBindings.includes(face)) return true;
                  return (
                    cssDeclarations.filter((candidate) => {
                      const range = weightRange(candidate.fontWeight);
                      return (
                        candidate.status === "loaded" &&
                        candidate.stretch === "normal" &&
                        isExpectedFamily(candidate) &&
                        weight >= range.min &&
                        weight <= range.max &&
                        covers(candidate.unicodeRange, character)
                      );
                    }).length === 1
                  );
                });
              return hasBoundSource
                ? []
                : [
                    `U+${character.codePointAt(0)!.toString(16).toUpperCase()}@${weight ?? "undeclared"}`,
                  ];
            });
            if (rendered.length && missing.length) {
              errors.push(
                `${row.selector}: ${expected.postScript} has no matching verified face source for ${missing.join(", ")}`,
              );
            }
            return (
              rendered.length > 0 &&
              (expected.glyphCount === undefined ||
                rendered.reduce((count, font) => count + font.glyphCount, 0) ===
                  expected.glyphCount) &&
              characters.length > 0 &&
              missing.length === 0
            );
          })
          .every(Boolean);
        if (
          !row.text ||
          !probe.text.test(row.text) ||
          !allFacesMatch ||
          row.fonts.some((font) => {
            if (seen.has(font) || !font.glyphCount) return false;
            const expected = probe.disclosureMarker;
            return (
              !expected ||
              !row.disclosureMarker ||
              !font.isCustomFont ||
              font.postScriptName !== expected.postScript ||
              font.glyphCount !== expected.glyphCount ||
              !boundFaces.some((face) => face.fontFamily === font.familyName)
            );
          })
        ) {
          errors.push(
            `${row.selector}: expected rendered ${probe.faces.map((face) => face.postScript).join(", ")} for ${probe.text}; got ${JSON.stringify(row)}`,
          );
        }
      }
      return { faces, usedFaces: loaded, cssBindings, events, assets, canceled, errors };
    },
  };
}

async function inspect(
  url: URL,
  scenario: FontScenario,
  trusted: ReturnType<typeof trustedFonts> | undefined,
  stage: (value: string) => void,
) {
  // ブラウザごとにプロファイルを作り、前の画面のフォントキャッシュを引き継がない。
  stage("browser launch");
  const browser = await CdpBrowser.launch();
  try {
    stage("CDP setup");
    const page = await browser.openPage();
    const origin = url.origin;
    const fonts = await watchBrowserFonts(page, origin, trusted);
    try {
      const cookie = {
        url: url.origin,
        name: "chiptube-display",
        value: `${scenario.locale}.light.light`,
      };
      // Chromiumの起動直後に応答が消えることがあるため、同じCookieを一度だけ再送する。
      const { success } = await page
        .send("Network.setCookie", cookie, 5_000)
        .catch((error: unknown) => {
          if (
            !(error instanceof Error) ||
            error.message !== "CDP timeout waiting for Network.setCookie"
          )
            throw error;
          return page.send("Network.setCookie", cookie, 10_000);
        });
      assert.equal(success, true, "display cookie");
      stage("navigation");
      const navigation = await page.send("Page.navigate", { url: url.href }, 45_000);
      assert.equal(navigation.errorText, undefined, "font verification navigation");
      await page.waitFor(
        `location.href === ${JSON.stringify(url.href)} && document.readyState !== "loading"`,
        `DOM for ${url.pathname}`,
        45_000,
      );
      stage("early sample");
      const early = await sampleFontProbes(page, scenario.probes).catch((error: unknown) => ({
        error: String(error),
      }));
      stage("font settlement");
      await page.waitFor(
        `document.readyState === "complete" &&
          document.documentElement.lang === ${JSON.stringify(scenario.locale)} &&
          ${JSON.stringify(scenario.probes.map(({ selector }) => selector))}
            .every(selector => document.querySelector(selector))`,
        `font probes on ${url.pathname} (${scenario.locale})`,
        25_000,
      );
      const settled = await sampleStableFonts(
        async () => {
          await page.eval(`
            globalThis.fontVerificationReady = false;
            void document.fonts.ready.then(() => { globalThis.fontVerificationReady = true; });
          `);
          await page.waitFor(
            'globalThis.fontVerificationReady && document.fonts.status === "loaded"',
            "document fonts",
            6_000,
          );
        },
        () => sampleFontProbes(page, scenario.probes),
        () => page.eval<FontState>(fontState),
      );
      stage("asset and glyph verification");
      return {
        path: scenario.path,
        locale: scenario.locale,
        early,
        settled,
        ...(await fonts.verify(scenario.probes, settled)),
      };
    } finally {
      fonts.close();
    }
  } finally {
    await browser.close();
  }
}

export function startFontReport() {
  const path = process.env.FONT_REPORT_PATH;
  const smoke = process.env.FONT_SMOKE_ONLY === "1";
  const report = {
    mode: smoke ? "smoke" : "certification",
    trusted: false,
    status: "running",
    stage: "setup",
    errors: [] as string[],
    scenarios: [] as Array<{
      path: string;
      locale: string;
      status: string;
      stage: string;
      errors: string[];
      evidence?: Awaited<ReturnType<typeof inspect>>;
    }>,
  };
  const save = () => {
    if (path) writeFileSync(path, JSON.stringify(report, null, 2) + "\n");
  };
  save();
  return {
    report,
    save,
    smoke,
    fail(error: unknown) {
      report.status = "failed";
      report.errors.push(String(error));
      save();
    },
  };
}

export async function verifyBrowserFonts(
  baseUrl: string | undefined,
  scenarios = fontScenarios,
  session = startFontReport(),
) {
  const { report, smoke, save } = session;
  try {
    report.stage = "configuration";
    assert.ok(baseUrl, "Set TEST_URL to the local ChipTube server");
    const origin = assertLocalBrowserUrl(baseUrl).origin;
    assert.ok(scenarios.length, "No font scenarios configured");
    report.stage = "trusted sources";
    const trusted = smoke
      ? undefined
      : trustedFonts(process.env.FONT_TRUSTED_MEDIA, process.env.FONT_TRUSTED_CSS);
    report.trusted = Boolean(trusted);
    console.log(smoke ? "Font smoke only (trusted: false)" : "Font certification (trusted: true)");
    report.scenarios = scenarios.map(({ path, locale }) => ({
      path,
      locale,
      status: "pending",
      stage: "navigation",
      errors: [],
    }));
    for (const [index, scenario] of scenarios.entries()) {
      const entry = report.scenarios[index];
      entry.status = "running";
      const stage = (value: string) => {
        report.stage = value;
        entry.stage = value;
      };
      try {
        stage("navigation");
        const url = new URL(scenario.path, origin);
        assert.equal(url.origin, origin, "font scenario must start on the test origin");
        entry.evidence = await inspect(url, scenario, trusted, stage);
        entry.errors = entry.evidence.errors;
      } catch (error) {
        entry.errors.push(String(error));
      }
      entry.status = entry.errors.length ? "failed" : "passed";
      for (const error of entry.errors)
        report.errors.push(`${scenario.path} (${scenario.locale}) [${entry.stage}]: ${error}`);
      save();
      if (!entry.evidence) break;
    }
    assert.ok(!report.errors.length, `browser font verification\n${report.errors.join("\n")}`);
    report.status = smoke ? "smoke-passed" : "passed";
    report.stage = "complete";
    save();
  } catch (error) {
    if (!report.errors.length) session.fail(error);
    else {
      report.status = "failed";
      save();
    }
    throw error;
  }
}
