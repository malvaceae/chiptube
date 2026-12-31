import assert from "node:assert/strict";
import { test } from "node:test";
import type { WheelEvent } from "react";
import { keepNumberOnWheel } from "@/app/studio/number-input";

test("wheel protection ends before the next edit even if the timer has not run", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const input = Object.assign(new EventTarget(), {
    readOnly: false,
    ownerDocument: { activeElement: null as EventTarget | null },
  });
  const wheel = () => keepNumberOnWheel({ currentTarget: input } as WheelEvent<HTMLInputElement>);
  wheel();
  assert.equal(input.readOnly, false);
  input.ownerDocument.activeElement = input;
  for (const type of ["keydown", "paste", "compositionstart", "pointerdown", "blur"]) {
    wheel();
    assert.equal(input.readOnly, true);
    input.dispatchEvent(new Event(type));
    assert.equal(input.readOnly, false);
  }
  wheel();
  wheel();
  assert.equal(input.readOnly, true);
  t.mock.timers.tick(1);
  assert.equal(input.readOnly, false);
  input.readOnly = true;
  wheel();
  t.mock.timers.tick(1);
  assert.equal(input.readOnly, true);
});
