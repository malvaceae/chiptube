import assert from "node:assert/strict";
import { test } from "node:test";
import { framePanelPosition } from "./frame-panel";

const panel = { width: 218, height: 129 };
const viewport = { width: 375, height: 812 };

test("描画上限は歯車の右端にそろえ、上に収まらないときは下に開く", () => {
  const button = { right: 326, top: 281, bottom: 325 };
  assert.deepEqual(framePanelPosition(button, panel, viewport), { left: 108, top: 144 });
  assert.deepEqual(framePanelPosition({ ...button, top: 80, bottom: 124 }, panel, viewport), {
    left: 108,
    top: 132,
  });
});

test("画面の隅や上下どちらにも余裕がない高さでも描画上限を画面に収める", () => {
  const short = { width: 320, height: 160 };
  assert.deepEqual(framePanelPosition({ right: 40, top: 0, bottom: 44 }, panel, short), {
    left: 8,
    top: 8,
  });
  assert.deepEqual(framePanelPosition({ right: 320, top: 185, bottom: 229 }, panel, short), {
    left: 94,
    top: 23,
  });
});
