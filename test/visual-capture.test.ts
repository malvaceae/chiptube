import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, join } from "node:path";
import { test } from "node:test";
import { assertLocalBrowserUrl, CdpBrowser } from "./cdp";
import { fontScenarios, sampleFontProbes, trustedFonts, type FontProbe } from "./font-verification";
import { watchVisualCapture } from "./visual-capture";

const jaFace = { family: "IBM Plex Sans JP", postScript: "IBMPlexSansJP-Regular" };
const deleteProbe: FontProbe = {
  selector: "form details summary",
  text: /^アカウントを削除$/,
  weight: 400,
  faces: [{ ...jaFace, glyphCount: 8 }],
};

function sources() {
  return trustedFonts(process.env.FONT_TRUSTED_MEDIA, process.env.FONT_TRUSTED_CSS);
}

test("modal text escapes outside overflow but still respects clipping and occlusion", async () => {
  const browser = await CdpBrowser.launch();
  try {
    const page = await browser.openPage(500, 600);
    await page.send("DOM.enable");
    await page.send("CSS.enable");
    await page.eval(`(() => {
      globalThis.fontVerificationEvents = [];
      document.body.innerHTML = \`
        <style>
          html, body { margin: 0; height: 80px; overflow: hidden }
          dialog { position: fixed; top: 300px; left: 0; margin: 0; width: 320px; overflow: hidden }
          section { position: relative; height: 24px }
          #clip { width: 20px; overflow: hidden }
          #clipped, #dialog-clipped { position: absolute; left: 100px }
          #dialog-clipped { left: 360px; white-space: nowrap }
          #cover { position: absolute; inset: 0; background: black }
        </style>
        <dialog open>
          <section id="visible">Visible</section>
          <section id="clip"><span id="clipped">Clipped</span></section>
          <section><span id="dialog-clipped">Clipped</span></section>
          <section><span id="covered">Covered</span><div id="cover"></div></section>
        </dialog>\`;
    })()`);
    const visibility = async () => {
      const probes: FontProbe[] = ["visible", "clipped", "dialog-clipped", "covered"].map((id) => ({
        selector: "#" + id,
        text: /.+/,
        weight: 400,
        faces: [],
      }));
      return (await sampleFontProbes(page, probes, true)).rows.map(({ visible }) => visible);
    };
    assert.deepEqual(await visibility(), [false, false, false, false], "non-modal dialog");
    await page.eval(`(() => {
      const dialog = document.querySelector("dialog");
      dialog.close();
      dialog.showModal();
    })()`);
    assert.deepEqual(await visibility(), [true, false, false, false], "top-layer dialog");
    await page.eval(`document.querySelector("#cover").remove()`);
    assert.deepEqual(await visibility(), [true, false, false, true], "uncovered text");
  } finally {
    await browser.close();
  }
});

test("visual settlement requires the late Japanese label, the exact route and genuine font responses", async () => {
  const trusted = sources();
  const css = process.env.FONT_TRUSTED_CSS!;
  const sheets = statSync(css).isDirectory()
    ? readdirSync(css)
        .filter((file) => file.endsWith(".css"))
        .map((file) => join(css, file))
    : [css];
  const rules = sheets
    .flatMap((file) => [...readFileSync(file, "utf8").matchAll(/@font-face\s*\{[^}]+\}/g)])
    .map(([rule]) => rule)
    .filter((rule) => /font-family:\s*["']?IBM Plex Sans JP/.test(rule))
    .map((rule) => rule.replace(/url\(['"]?[^)'"]*\/([^/)'"]+\.woff2)['"]?\)/g, "url(/font/$1)"))
    .join("\n");
  const fontFiles = new Set(trusted.fonts.values());
  const server = createServer((request, response) => {
    const path = request.url!;
    if (path.startsWith("/font/")) {
      const file = basename(path);
      if (!fontFiles.has(file)) {
        response.writeHead(404).end();
      } else if (request.headers.referer?.includes("failed")) {
        response.writeHead(503).end();
      } else if (request.headers.referer?.includes("literal")) {
        response.writeHead(200, { "content-type": "font/woff2" }).end("/font/" + file);
      } else {
        response
          .writeHead(200, { "content-type": "font/woff2" })
          .end(readFileSync(join(process.env.FONT_TRUSTED_MEDIA!, file)));
      }
      return;
    }
    const weighted = /weight|source-event/.test(path);
    const cssRules = path.includes("missing-weight")
      ? rules.replace(/@font-face\s*\{[^}]*font-weight:\s*600\s*;[^}]*\}/g, "")
      : path.includes("source-event-ambiguous")
        ? rules.replace(/src:([^;]+);/g, 'src:$1,url(/ambiguous.woff2) format("woff2");')
        : path.includes("source-event-wrong-range")
          ? rules.replace(
              /unicode-range:([^;}]*U\+4F5C[^;}]*U\+54C1[^;}]*)([;}])/gi,
              "unicode-range:$1,U+1F6FF$2",
            )
          : rules;
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`
      <!doctype html><html lang="ja"><meta charset="utf-8">
      <style>${cssRules} summary { display: block; font-family: "IBM Plex Sans JP", sans-serif;
        font-weight: ${weighted ? 700 : 400}; }
      .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
      .fallback { font-family: sans-serif; }</style>
      <main>Fixture</main></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const origin = `http://127.0.0.1:${address.port}`;
    for (const mode of [
      "late",
      "late-weight",
      "missing-weight",
      "source-event-missing",
      "source-event-ambiguous",
      "source-event-wrong-range",
      "wrong-route",
      "navigation",
      "failed",
      "literal",
      "clipped",
      "fallback",
    ]) {
      const browser = await CdpBrowser.launch();
      try {
        const page = await browser.openPage(375, 800);
        const url = `${origin}/settings?tab=profile&case=${mode}`;
        const omitSourceEvent = mode.startsWith("source-event");
        if (omitSourceEvent) {
          const onEvent = page.onEvent.bind(page);
          page.onEvent = (listener) =>
            onEvent((method, params) => {
              const face = params.font as
                | { fontFamily?: string; fontWeight?: string; unicodeRange?: string }
                | undefined;
              if (
                method === "CSS.fontsUpdated" &&
                face?.fontFamily === jaFace.family &&
                face.fontWeight === "600" &&
                face.unicodeRange?.includes("U+4F5C") &&
                face.unicodeRange.includes("U+54C1")
              )
                return;
              listener(method, params);
            });
        }
        const probe =
          mode.includes("weight") || omitSourceEvent
            ? {
                ...deleteProbe,
                weight: 700,
                text: omitSourceEvent ? /^作品$/ : deleteProbe.text,
                faces: [
                  {
                    ...deleteProbe.faces[0],
                    glyphCount: omitSourceEvent ? 2 : 8,
                    postScript:
                      mode === "late-weight" || omitSourceEvent
                        ? "IBMPlexSansJP-SemiBold"
                        : jaFace.postScript,
                  },
                ],
              }
            : deleteProbe;
        const capture = await watchVisualCapture(
          page,
          { url, locale: "ja", probes: [probe] },
          trusted,
        );
        try {
          await page.goto(mode === "wrong-route" ? `${origin}/privacy` : url);
          assert.equal(
            await page.eval("document.fonts.ready.then(() => !!document.querySelector('summary'))"),
            false,
          );
          const initial = await capture.initial();
          assert.equal(initial.frame.targets[0], null);
          if (mode === "wrong-route") {
            await assert.rejects(capture.settled(), /Unexpected visual capture route/);
            continue;
          }
          const settled = capture.settled(mode === "clipped" ? 1_500 : 8_000);
          const accepts =
            mode === "late" || mode === "late-weight" || mode === "source-event-missing";
          const checked = accepts
            ? settled
            : assert.rejects(
                settled,
                {
                  navigation: /Navigation during visual settlement/,
                  "missing-weight": /no matching verified face source for .*@600/,
                  "source-event-ambiguous": /U\+4F5C@600, U\+54C1@600/,
                  "source-event-wrong-range": /U\+4F5C@600, U\+54C1@600/,
                  failed: /HTTP status|loadingFailed|ERR_/,
                  literal: /invalid WOFF2 signature/,
                  clipped: /Expected target text is not visible/,
                  fallback: /expected rendered IBMPlexSansJP-Regular/,
                }[mode]!,
              );
          await page.waitFor("globalThis.visualCapture.trace.length > 0", "cold render sample");
          await page.raf(4);
          if (mode === "navigation") {
            await page.eval("history.pushState(null, '', '/privacy'); history.back()");
          } else {
            const className = mode === "clipped" ? "sr" : mode === "fallback" ? "fallback" : "";
            await page.eval(`document.querySelector("main").innerHTML =
              '<form><details><summary class="${className}">${omitSourceEvent ? "作品" : "アカウントを削除"}</summary></details></form>'`);
          }
          const result = await checked;
          if (accepts) {
            assert.ok(result && result.proof.assets.length > 0);
            assert.match(result.frame.targets[0]?.text ?? "", probe.text);
            if (omitSourceEvent) assert.equal(result.proof.cssBindings.length, 1);
            assert.ok(
              result.glyphs.rows[0].fonts.some(
                ({ postScriptName }) => postScriptName === probe.faces[0].postScript,
              ),
            );
            assert.ok(
              capture.attempts.some(({ reason }) => reason === "Expected target text missing"),
            );
          }
        } finally {
          capture.close();
        }
      } finally {
        await browser.close();
      }
    }
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

interface StorageCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
}

const profilePath = "/settings?tab=profile";
const studioPath = "/studio";
const output = process.env.VISUAL_CAPTURE_DIR;
const studioSizes = [0, 20, 24];
const profiles = [
  {
    name: "profile-ja-375",
    path: profilePath,
    minimum: 0,
    probes: [
      fontScenarios[0].probes[0],
      // Chromiumは既定の開閉マーカーもsummaryの描画字形数に含める。
      { ...deleteProbe, disclosureMarker: { postScript: "Inter", glyphCount: 2 } },
    ],
  },
  ...studioSizes.map((minimum) => ({
    name: `studio-ja-375-min-${minimum}`,
    path: studioPath,
    minimum,
    probes: [
      {
        selector: ".tools span:not([class])",
        text: /^BPM$/,
        weight: 500,
        faces: [{ family: "Inter", postScript: "Inter-Medium" }],
      },
      { selector: ".saved", text: /^未保存$/, weight: 400, faces: [jaFace] },
      fontScenarios[2].probes[0],
    ],
  })),
];

for (const scenario of profiles) {
  test(`capture ${scenario.name}`, { skip: !output }, async () => {
    const origin = assertLocalBrowserUrl(process.env.TEST_URL!).origin;
    const directory = join(output!, scenario.name);
    mkdirSync(output!, { recursive: true });
    mkdirSync(directory);
    const browser = await CdpBrowser.launch({ minimumFontSize: scenario.minimum });
    const evidencePath = join(directory, "evidence.json");
    const write = (evidence: object) =>
      writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + "\n");
    try {
      const page = await browser.openPage(375, 800);
      const minimumProbeHeight = await page.eval<number>(`(() => {
        const probe = document.createElement("span");
        probe.style.cssText = "position:fixed;display:inline-block;font-size:10px;line-height:1";
        probe.textContent = "A";
        document.body.append(probe);
        const height = probe.getBoundingClientRect().height;
        probe.remove();
        return height;
      })()`);
      assert.equal(minimumProbeHeight, Math.max(10, scenario.minimum), "Chromium profile minimum");
      if (scenario.path === profilePath) {
        assert.ok(
          process.env.VISUAL_PROFILE_STORAGE,
          "Set VISUAL_PROFILE_STORAGE to local synthetic sign-in state",
        );
        const { cookies } = JSON.parse(
          readFileSync(process.env.VISUAL_PROFILE_STORAGE, "utf8"),
        ) as { cookies: StorageCookie[] };
        for (const { domain, ...cookie } of cookies) {
          if (domain !== new URL(origin).hostname) continue;
          const { success } = await page.send("Network.setCookie", { url: origin, ...cookie });
          assert.equal(success, true, "local synthetic sign-in cookie");
        }
      }
      await page.send("Network.setCookie", {
        url: origin,
        name: "chiptube-display",
        value: "ja.light.light",
      });
      const version = await browser.send("Browser.getVersion");
      const url = new URL(scenario.path, origin).href;
      const capture = await watchVisualCapture(
        page,
        { url, locale: "ja", probes: scenario.probes },
        sources(),
      );
      let initial:
        | { frame: Awaited<ReturnType<typeof capture.initial>>["frame"]; sha256: string }
        | undefined;
      try {
        const navigation = await page.send("Page.navigate", { url });
        assert.equal(navigation.errorText, undefined, "visual capture navigation");
        await page.waitFor(
          "globalThis.visualCapture && document.readyState !== 'loading'",
          "first DOM",
        );
        const cold = await capture.initial();
        initial = {
          frame: cold.frame,
          sha256: createHash("sha256").update(cold.png).digest("hex"),
        };
        writeFileSync(join(directory, "initial.png"), cold.png, { flag: "wx" });
        const { png, ...settled } = await capture.settled();
        const trace = await capture.trace();
        writeFileSync(join(directory, "settled.png"), png, { flag: "wx" });
        write({
          status: "passed",
          scenario: scenario.name,
          minimumFontSize: scenario.minimum,
          minimumProbeHeight,
          version,
          initial,
          settled: { ...settled, sha256: createHash("sha256").update(png).digest("hex") },
          trace,
          attempts: capture.attempts,
        });
      } catch (error) {
        write({
          status: "excluded",
          scenario: scenario.name,
          version,
          initial,
          trace: await capture.trace().catch(String),
          attempts: capture.attempts,
          error: String(error),
          details: error instanceof assert.AssertionError ? error.actual : undefined,
        });
        throw error;
      } finally {
        capture.close();
      }
    } finally {
      await browser.close();
    }
  });
}
