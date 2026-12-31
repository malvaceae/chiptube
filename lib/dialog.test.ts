import assert from "node:assert/strict";
import { test } from "node:test";
import type { KeyboardEvent } from "react";
import { handleDialogKey } from "@/components/ui/dialog-key";

function escape({
  nested = true,
  locked = false,
  repeat = false,
  composing = false,
  code = 27,
  key = "Escape",
  handled = false,
} = {}) {
  let stopped = false;
  let dismissed = 0;
  const event = {
    currentTarget: { parentElement: { closest: () => (nested ? {} : null) } },
    key,
    repeat,
    defaultPrevented: handled,
    nativeEvent: { isComposing: composing, keyCode: code },
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      stopped = true;
    },
  };
  handleDialogKey(event as unknown as KeyboardEvent<HTMLDialogElement>, locked, () => dismissed++);
  return { prevented: event.defaultPrevented, stopped, dismissed };
}

test("Escape closes only the nested dialog without a browser cancel on its parent", () => {
  assert.deepEqual(escape(), { prevented: true, stopped: true, dismissed: 1 });
  assert.deepEqual(escape({ locked: true }), { prevented: true, stopped: true, dismissed: 0 });
  assert.deepEqual(escape({ nested: false }), { prevented: false, stopped: false, dismissed: 0 });
});

test("holding Escape, composing or closing suggestions never dismisses another dialog", () => {
  for (const nested of [true, false]) {
    const cases = [{ repeat: true }, { composing: true }, { code: 229 }, { handled: true }];
    for (const condition of cases)
      assert.deepEqual(escape({ nested, ...condition }), {
        prevented: true,
        stopped: false,
        dismissed: 0,
      });
    assert.deepEqual(escape({ nested, key: "Enter" }), {
      prevented: false,
      stopped: false,
      dismissed: 0,
    });
  }
});
