import assert from "node:assert/strict";
import { test } from "node:test";
import type { KeyboardEvent } from "react";
import { panelActivation } from "@/components/ui/panel-activation";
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

test("a held Enter cannot reopen a dialog after closing it or moving between launchers", () => {
  const clicks: string[] = [];
  function button(label: string) {
    const currentTarget = { click: () => clicks.push(label) } as unknown as HTMLButtonElement;
    const event = { key: "Enter", currentTarget, nativeEvent: { isComposing: false, keyCode: 13 } };
    return {
      down(repeat = false) {
        let prevented = false;
        panelActivation.onKeyDown({ ...event, repeat, preventDefault: () => (prevented = true) });
        assert.ok(prevented);
      },
      blur: () => panelActivation.onBlur(event),
      up: () => panelActivation.onKeyUp(event),
    };
  }
  const title = button("title");
  const upload = button("upload");
  title.down();
  title.blur();
  upload.down(true);
  upload.up();
  title.up();
  assert.deepEqual(clicks, []);
  upload.down();
  for (let i = 0; i < 4; i++) upload.down(true);
  assert.deepEqual(clicks, []);
  upload.up();
  assert.deepEqual(clicks, ["upload"]);
  upload.blur();
  // 「閉じる」の押下で起点に戻ると、起点には反復と解放だけが届く。
  upload.down(true);
  upload.up();
  assert.deepEqual(clicks, ["upload"]);
  upload.down();
  upload.up();
  assert.deepEqual(clicks, ["upload", "upload"]);
});
