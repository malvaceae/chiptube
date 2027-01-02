import { test } from "node:test";
import assert from "node:assert/strict";
import { CdpBrowser } from "./cdp";
import {
  isTransparentColor,
  matchingFontWeight,
  sampleStableFonts,
  verifyBrowserFonts,
} from "./font-verification";

test("hidden color detection checks alpha instead of color channels", () => {
  assert.equal(isTransparentColor("rgb(0, 0, 0)"), false);
  assert.equal(isTransparentColor("rgb(255, 102, 0)"), false);
  assert.equal(isTransparentColor("rgba(0, 0, 0, 0)"), true);
  assert.equal(isTransparentColor("hsla(30, 100%, 50%, 0.0)"), true);
  assert.equal(isTransparentColor("rgb(255 102 0 / 0%)"), true);
  assert.equal(isTransparentColor("hsl(30 100% 50% / 0.00)"), true);
  assert.equal(isTransparentColor("oklch(0.5 0.1 30 / 0)"), true);
  assert.equal(isTransparentColor("color(srgb 1 0 0 / 0)"), true);
  assert.equal(isTransparentColor("rgba(0, 0, 0, 0.5)"), false);
  assert.equal(isTransparentColor("oklch(0.5 0.1 30 / 0.5)"), false);
  assert.equal(isTransparentColor("transparent"), true);
});

test("serialized hidden-color predicate recognizes Chromium color-mix output", async () => {
  const browser = await CdpBrowser.launch();
  try {
    const page = await browser.openPage();
    const result = await page.eval<{ color: string; hidden: boolean }>(
      `(() => {
        const isTransparentColor = (${isTransparentColor.toString()});
        const probe = document.createElement("span");
        probe.style.color = "color-mix(in srgb, red 0%, transparent)";
        document.body.append(probe);
        const color = getComputedStyle(probe).color;
        return { color, hidden: isTransparentColor(color) };
      })()`,
    );
    assert.equal(result.hidden, true, `computed color-mix output was ${result.color}`);
  } finally {
    await browser.close();
  }
});

test("font settlement discards a snapshot when a new loading cycle starts", async () => {
  let attempt = 0;
  const settled = await sampleStableFonts(
    async () => void attempt++,
    async () => ({ status: "loaded", generation: attempt }),
    async () => ({ status: attempt === 1 ? "loading" : "loaded", generation: 2 }),
  );
  assert.equal(settled.generation, 2);
  assert.equal(attempt, 2);
  await assert.rejects(
    sampleStableFonts(
      async () => {},
      async () => ({ status: "loaded", generation: 0 }),
      async () => ({ status: "loaded", generation: 1 }),
    ),
    /all three settled samples/,
  );
});

test("font weight matching uses declared ranges and CSS search order", () => {
  assert.equal(matchingFontWeight(700, ["400", "600"]), 600);
  assert.equal(matchingFontWeight(700, ["400", "600", "900"]), 900);
  assert.equal(matchingFontWeight(650, ["600", "100 900"]), 650);
  assert.equal(matchingFontWeight(900, ["100 800"]), 800);
  assert.equal(matchingFontWeight(450, ["400", "500", "600"]), 500);
  assert.equal(matchingFontWeight(500, ["400", "600"]), 400);
  assert.equal(matchingFontWeight(350, ["200", "400"]), 200);
  assert.equal(matchingFontWeight(700, []), undefined);
});

test("browser renders the expected ChipTube fonts", async () => {
  await verifyBrowserFonts(process.env.TEST_URL);
});
