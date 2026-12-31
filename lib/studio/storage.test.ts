import assert from "node:assert/strict";
import { it } from "node:test";
import { createDefaultStudioProject } from "./project";
import { draftSaveStatus, loadStudioLibrary, StudioDraft } from "./storage";

it("keeps a failed save visible across retries and edits until the current draft is saved", () => {
  const project = createDefaultStudioProject();
  const edit = { ...project, title: "Edited" };
  const saving = { saved: null, saveWarning: false };
  const retrying = { saved: null, saveWarning: true };
  assert.deepEqual(draftSaveStatus(project, null), saving);
  assert.deepEqual(draftSaveStatus(edit, { project, status: "saved" }), saving);
  assert.deepEqual(draftSaveStatus(project, { project, status: "failed" }), {
    saved: false,
    saveWarning: true,
  });
  assert.deepEqual(draftSaveStatus(project, { project, status: "retrying" }), retrying);
  assert.deepEqual(draftSaveStatus(edit, { project, status: "retrying" }), retrying);
  assert.deepEqual(draftSaveStatus(edit, { project, status: "failed" }), retrying);
  assert.deepEqual(draftSaveStatus(edit, { project: edit, status: "saved" }), {
    saved: true,
    saveWarning: false,
  });
});

it("orders Studio saves and handles failures and conflicts", { timeout: 5000 }, async (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "indexedDB", previous);
    else Reflect.deleteProperty(globalThis, "indexedDB");
  });

  let stores = new Map<string, Map<string, unknown>>();
  const opened: [string, number][] = [];
  let closed = 0;
  let blocked = false;
  const pending: ((abort?: boolean) => void)[] = [];
  const db = {
    createObjectStore(name: string) {
      assert.ok(!stores.has(name));
      stores.set(name, new Map());
    },
    close() {
      closed++;
    },
    transaction() {
      const next = structuredClone(stores);
      const read = (result: unknown) => {
        const request = { result, onsuccess: () => {} };
        queueMicrotask(() => request.onsuccess());
        return request;
      };
      const tx = {
        error: null as DOMException | null,
        objectStore: (name: string) => {
          const data = next.get(name);
          assert.ok(data);
          const put = (value: unknown, id: string) => data.set(id, structuredClone(value));
          return {
            get: (id: string) => read(data.get(id)),
            getAll: () => read([...data.values()]),
            put,
            add(value: unknown, id: string) {
              if (data.has(id)) tx.error = new DOMException("Duplicate key", "ConstraintError");
              else put(value, id);
            },
            delete: (id: string) => data.delete(id),
          };
        },
        oncomplete: () => {},
        onabort: () => {},
        abort: () => tx.onabort(),
      };
      pending.push((abort) => {
        if (abort || tx.error) return tx.onabort();
        stores = next;
        tx.oncomplete();
      });
      return tx;
    },
  };
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    value: {
      open(name: string, version: number) {
        opened.push([name, version]);
        const request = {
          result: db,
          onblocked: () => {},
          onupgradeneeded: () => {},
          onsuccess: () => {},
        };
        queueMicrotask(() => {
          if (opened.length === 1) request.onupgradeneeded();
          if (blocked) request.onblocked();
          request.onsuccess();
        });
        return request;
      },
    },
  });

  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
  const draft = createDefaultStudioProject();
  const session = new StudioDraft(draft);
  const edit = session.save({ ...draft, title: "Edited" });
  const undo = session.save(draft);
  const restored = loadStudioLibrary();
  await turn();
  assert.deepEqual(opened, [["chiptube-studio", 1]]);
  assert.deepEqual([...stores.keys()].sort(), ["catalog", "projects", "state"]);
  pending.shift()!();
  assert.equal((await edit).revision, 1);
  await turn();
  assert.equal(opened.length, 2);
  pending.shift()!();
  assert.equal((await undo).revision, 2);
  await turn();
  pending.shift()!();
  const saved = await restored;
  assert.equal(saved.project?.title, draft.title);
  assert.ok(saved.project);
  assert.equal(session.matches(saved), true);
  assert.equal(session.matches({ ...saved, revision: 1 }), false);
  assert.equal(session.matches({ ...saved, project: { ...saved.project, id: "another" } }), false);
  assert.equal(session.matches({ ...saved, project: { ...saved.project, updatedAt: 0 } }), false);
  assert.equal(new StudioDraft(draft).matches(saved), false);
  assert.equal(session.matches({ ...saved, project: null }), false);

  const failed = session.save({ ...draft, title: "Write failed" });
  await turn();
  pending.shift()!(true);
  await assert.rejects(failed, /write failed/);
  const read = loadStudioLibrary();
  await turn();
  pending.shift()!(true);
  await assert.rejects(read, /read failed/);
  assert.equal(closed, 5);
  const other = new StudioDraft(draft, 2);
  const first = session.save({ ...draft, title: "One" });
  const second = other.save({ ...draft, title: "Two" });
  await turn();
  pending.shift()!();
  assert.equal((await first).revision, 3);
  assert.equal(session.matches(saved), false);
  await turn();
  pending.shift()!();
  const copy = await second;
  assert.equal(other.copied, true);
  assert.notEqual(copy.id, draft.id);
  assert.equal(copy.revision, 1);
  const latest = loadStudioLibrary();
  await turn();
  pending.shift()!();
  const result = await latest;
  assert.equal(result.project?.title, "Two");
  assert.equal(other.matches(result), true);
  assert.equal(session.matches(result), false);
  assert.deepEqual(result.entries.map((e) => e.title).sort(), ["One", "Two"]);
  blocked = true;
  await assert.rejects(loadStudioLibrary(), /storage is blocked/);
  assert.equal(closed, 9);
  blocked = false;

  const collision = createDefaultStudioProject();
  const original = { id: collision.id, title: "Already stored" };
  stores.get("projects")!.set(collision.id, original);
  const save = new StudioDraft(collision).save(collision);
  await turn();
  pending.shift()!();
  await assert.rejects(save, { name: "ConstraintError" });
  assert.deepEqual(stores.get("projects")!.get(collision.id), original);
  assert.equal(stores.get("catalog")!.has(collision.id), false);
  assert.equal(stores.get("state")!.get("active"), copy.id);

  const stale = new StudioDraft(draft, 2);
  const removal = stale.remove();
  const denied = assert.rejects(removal, /changed/);
  await turn();
  await denied;
  assert.equal(closed, 11);
});
