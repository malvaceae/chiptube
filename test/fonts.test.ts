import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyBrowserFonts } from "./font-verification";

test("browser renders the expected ChipTube fonts", async () => {
  const url = process.env.TEST_URL;
  assert.ok(url, "Set TEST_URL to the local ChipTube server");
  await verifyBrowserFonts(url);
});
