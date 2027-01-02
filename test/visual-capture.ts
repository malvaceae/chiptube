import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { assertLocalBrowserUrl, type CdpPage } from "./cdp";
import {
  sampleFontProbes,
  type FontProbe,
  trustedFonts,
  watchBrowserFonts,
} from "./font-verification";

interface CaptureState {
  url: string;
  locale: string;
  probes: FontProbe[];
}

interface RenderFrame {
  ms: number;
  url: string;
  locale: string;
  status: string;
  fontEvents: number;
  viewport: number[];
  targets: Array<{ id: number; text: string; box: number[]; appearance: string[] } | null>;
}

export async function watchVisualCapture(
  page: CdpPage,
  state: CaptureState,
  trusted: ReturnType<typeof trustedFonts>,
) {
  const expectedUrl = assertLocalBrowserUrl(state.url);
  assert.ok(state.probes.length, "A visual capture needs visible font probes");
  const { frameTree } = (await page.send("Page.getFrameTree")) as {
    frameTree: { frame: { id: string } };
  };
  const mainFrame = frameTree.frame.id;
  const font = await watchBrowserFonts(page, expectedUrl.origin, trusted);
  let navigation = 0;
  const unsubscribe = page.onEvent((method, params) => {
    if (
      params.frameId === mainFrame &&
      (method === "Page.navigatedWithinDocument" || method === "Page.frameStartedNavigating")
    ) {
      navigation++;
    }
    if (method === "Page.frameNavigated" && !(params.frame as { parentId?: string }).parentId) {
      navigation++;
    }
  });
  try {
    await page.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `(() => {
        if (window !== top) return;
        const selectors = ${JSON.stringify(state.probes.map(({ selector }) => selector))};
        const ids = new WeakMap(), trace = [];
        let serial = 0, sequence = 0, previous = "";
        function take() {
          const targets = selectors.map(selector => {
            const node = document.querySelector(selector);
            if (!node) return null;
            if (!ids.has(node)) ids.set(node, ++serial);
            const { x, y, width, height } = node.getBoundingClientRect();
            const css = getComputedStyle(node);
            const appearance = [css.visibility, css.opacity, css.color, css.font,
              css.letterSpacing, css.lineHeight, css.clipPath];
            return { id: ids.get(node), text: node.textContent.trim(),
              box: [x, y, width, height], appearance };
          });
          const frame = { url: location.href, locale: document.documentElement?.lang,
            status: document.fonts.status, fontEvents: globalThis.fontVerificationEvents.length,
            viewport: [innerWidth, innerHeight, scrollX, scrollY, devicePixelRatio],
            targets };
          const key = JSON.stringify(frame);
          const ms = performance.now();
          if (key !== previous) {
            previous = key; sequence++;
            trace.push({ ms, ...frame });
            if (trace.length > 500) trace.splice(100, 1);
          }
          return { key, frame: { ms, ...frame }, sequence };
        }
        globalThis.visualCapture = { trace, sample: take };
        function tick() {
          globalThis.visualCapture.sample();
          requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);
      })()`,
    });
  } catch (error) {
    unsubscribe();
    font.close();
    throw error;
  }

  const attempts: Array<{ ms: number; reason: string }> = [];
  const trace = () => page.eval<RenderFrame[]>("globalThis.visualCapture?.trace ?? []");
  const screen = async () => {
    const { data } = (await page.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: false,
    })) as { data: string };
    return Buffer.from(data, "base64");
  };
  const stamp = async () => ({
    ...(await page.eval<{ key: string; sequence: number; frame: RenderFrame }>(
      "globalThis.visualCapture.sample()",
    )),
    ...font.state(),
    navigation,
  });

  return {
    trace,
    attempts,
    async initial() {
      const frame = await stamp();
      return { frame: frame.frame, png: await screen() };
    },
    async settled(timeoutMs = 12_000) {
      const started = performance.now();
      const expectedNavigation = navigation;
      const sameStamp = (before: Awaited<ReturnType<typeof stamp>>, after: typeof before) =>
        before.key === after.key &&
        before.sequence === after.sequence &&
        before.generation === after.generation &&
        after.pending === 0;
      const sameRoute = (sample: Awaited<ReturnType<typeof stamp>>) => {
        assert.equal(sample.navigation, expectedNavigation, "Navigation during visual settlement");
        assert.equal(sample.frame.url, expectedUrl.href, "Unexpected visual capture route");
        assert.equal(sample.frame.locale, state.locale, "Unexpected visual capture locale");
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      let expired = false;
      const record = (reason: string) => {
        if (attempts.at(-1)?.reason !== reason) {
          attempts.push({ ms: performance.now() - started, reason });
        }
      };
      const measure = async () => {
        for (let candidates = 0; !expired && candidates < 3;) {
          await page.raf(2);
          const before = await stamp();
          sameRoute(before);
          if (before.frame.status !== "loaded" || before.pending) continue;
          if (
            !state.probes.every((probe, index) =>
              probe.text.test(before.frame.targets[index]?.text ?? ""),
            )
          ) {
            record("Expected target text missing");
            continue;
          }
          const glyphs = await sampleFontProbes(page, state.probes, true);
          if (!glyphs.rows.every((row) => row.visible)) {
            record("Expected target text is not visible");
            continue;
          }
          candidates++;
          const proof = await font.verify(state.probes, glyphs);
          if (expired) break;
          const verified = await stamp();
          sameRoute(verified);
          if (sameStamp(before, verified)) {
            assert.deepEqual(proof.errors, [], "Visual font proof failed");
            const first = await screen();
            await page.raf(2);
            const png = await screen();
            const afterGlyphs = await sampleFontProbes(page, state.probes, true);
            const after = await stamp();
            sameRoute(after);
            if (
              sameStamp(before, after) &&
              JSON.stringify(glyphs.rows) === JSON.stringify(afterGlyphs.rows) &&
              first.equals(png)
            ) {
              return {
                png,
                proof,
                frame: after.frame,
                glyphs,
                elapsedMs: performance.now() - started,
              };
            }
          }
          record("Rendering changed during verification or capture");
        }
        throw new Error("No stable visual capture in three attempts");
      };
      try {
        return await Promise.race([
          measure(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              expired = true;
              reject(
                new Error(
                  `Visual settlement timed out: ${attempts.at(-1)?.reason ?? "font or frame pending"}`,
                ),
              );
            }, timeoutMs);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    close() {
      unsubscribe();
      font.close();
    },
  };
}
