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
  for (const type of [
    "keydown",
    "paste",
    "beforeinput",
    "compositionstart",
    "pointerdown",
    "blur",
  ]) {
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

test("the spin button returns after wheel propagation while the field stays editable", (t) => {
  const attributes = new Set<string>();
  const frames = new Map<number, () => void>();
  const view = Object.assign(new EventTarget(), {
    CSS: { supports: () => true },
    getComputedStyle: t.mock.fn(() => {
      assert(attributes.has("data-wheel-scroll"));
      return { display: "inline-block" };
    }),
    requestAnimationFrame(callback: () => void) {
      frames.set(1, callback);
      return 1;
    },
    cancelAnimationFrame: (id: number) => frames.delete(id),
  });
  const input = {
    readOnly: false,
    ownerDocument: { activeElement: null as object | null, defaultView: view },
    hasAttribute: (name: string) => attributes.has(name),
    setAttribute: (name: string) => attributes.add(name),
    removeAttribute: (name: string) => attributes.delete(name),
  };
  input.ownerDocument.activeElement = input;
  const event = { currentTarget: input } as unknown as WheelEvent<HTMLInputElement>;
  keepNumberOnWheel(event);
  assert.equal(input.readOnly, false);
  assert(attributes.has("data-wheel-scroll"));
  assert.equal(view.getComputedStyle.mock.callCount(), 1);
  view.dispatchEvent(new Event("wheel"));
  assert.equal(attributes.size, 0);
  assert.equal(frames.size, 0);

  keepNumberOnWheel(event);
  assert(attributes.has("data-wheel-scroll"));
  for (const callback of frames.values()) callback();
  assert.equal(attributes.size, 0);
});
