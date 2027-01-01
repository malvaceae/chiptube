import { test } from "node:test";
import assert from "node:assert/strict";
import { sampleStableFonts, verifyBrowserFonts } from "./font-verification";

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

test("browser renders the expected ChipTube fonts", async () => {
  await verifyBrowserFonts(process.env.TEST_URL);
});
