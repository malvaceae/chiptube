import assert from "node:assert/strict";
import { it } from "node:test";
import { createDefaultStudioProject, type StudioProject } from "./project";
import { loadStudioProjectFromDb, saveStudioProjectToDb } from "./storage";

it("restores only after earlier saves including an undo on navigation and distinguishes read failures", async (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "indexedDB", previous);
    else Reflect.deleteProperty(globalThis, "indexedDB");
  });

  let stored: StudioProject | undefined;
  let opens = 0;
  let closed = 0;
  const pending: ((abort?: boolean) => void)[] = [];
  const db = {
    close() {
      closed++;
    },
    transaction() {
      let next: StudioProject | undefined;
      const tx = {
        objectStore: () => ({
          get: () => ({ result: stored }),
          put: (project: StudioProject) => {
            next = project;
          },
        }),
        oncomplete: () => {},
        onabort: () => {},
      };
      pending.push((abort) => {
        if (abort) return tx.onabort();
        if (next) stored = next;
        tx.oncomplete();
      });
      return tx;
    },
  };
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    value: {
      open() {
        opens++;
        const request = { result: db, onsuccess: () => {} };
        queueMicrotask(() => request.onsuccess());
        return request;
      },
    },
  });

  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
  const draft = createDefaultStudioProject();
  const edit = saveStudioProjectToDb({ ...draft, title: "Edited" });
  const undo = saveStudioProjectToDb(draft);
  const restored = loadStudioProjectFromDb();
  await turn();
  assert.equal(opens, 1);
  pending.shift()!();
  assert.equal(await edit, true);
  await turn();
  assert.equal(opens, 2);
  pending.shift()!();
  assert.equal(await undo, true);
  await turn();
  pending.shift()!();
  assert.equal((await restored)?.title, draft.title);

  const failed = saveStudioProjectToDb({ ...draft, title: "Write failed" });
  await turn();
  pending.shift()!(true);
  assert.equal(await failed, false);
  const read = loadStudioProjectFromDb();
  await turn();
  pending.shift()!(true);
  await assert.rejects(read, /read failed/);
  assert.equal(closed, 5);
});
