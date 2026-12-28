import { z } from "zod";
import { createStudioId, type StudioProject } from "./project";
import { migrateLegacyProject, restoreProject, snapshotProject } from "./snapshot";

const DB_NAME = "chiptube-studio-v1";
const LEGACY_KEY = "active-project";
const PROJECTS = "projects";
const CATALOG = "catalog";
const STATE = "state";
const ACTIVE = "active";

const entrySchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  updatedAt: z.int().nonnegative(),
  revision: z.int().positive(),
});
export type DraftInfo = z.infer<typeof entrySchema>;

export interface StudioLibrary {
  entries: DraftInfo[];
  unreadable?: boolean;
  project: StudioProject | null;
  revision: number;
}

function openStudioDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 2);
    request.onupgradeneeded = ({ oldVersion }) => {
      const db = request.result;
      const catalog = db.createObjectStore(CATALOG);
      const state = db.createObjectStore(STATE);
      if (oldVersion === 0) {
        db.createObjectStore(PROJECTS);
        return;
      }
      const tx = request.transaction!;
      const projects = tx.objectStore(PROJECTS);
      const old = projects.get(LEGACY_KEY);
      old.onsuccess = () => {
        if (old.result === undefined) return;
        try {
          // 旧下書きの検証と移行を同じ更新トランザクションに含め、失敗時は旧版のまま残す。
          const project = migrateLegacyProject(old.result);
          const { id, title, updatedAt } = project;
          projects.put(snapshotProject(project), id);
          catalog.put({ id, title, updatedAt, revision: 1 }, id);
          state.put(id, ACTIVE);
          if (id !== LEGACY_KEY) projects.delete(LEGACY_KEY);
        } catch {
          tx.abort();
        }
      };
    };
    request.onsuccess = () => resolve(request.result);
    request.onblocked = () => {
      request.onsuccess = () => request.result.close();
      reject(new Error("Studio storage is blocked."));
    };
    request.onerror = () => reject(request.error ?? new Error("Failed to open IndexedDB"));
  });
}

function read(request: IDBRequest): Promise<unknown> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB read failed"));
  });
}

type Stores = { projects: IDBObjectStore; catalog: IDBObjectStore; state: IDBObjectStore };

async function transact<T>(
  mode: IDBTransactionMode,
  run: (stores: Stores) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  const db = await openStudioDb();
  try {
    signal?.throwIfAborted();
    const tx = db.transaction([PROJECTS, CATALOG, STATE], mode);
    const abort = () => {
      try {
        tx.abort();
      } catch (error) {
        // 完了通知との間で確定済みの場合だけ取り消せない。
        if (!(error instanceof DOMException && error.name === "InvalidStateError")) throw error;
      }
    };
    signal?.addEventListener("abort", abort, { once: true });
    const completed = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () =>
        reject(
          tx.error ??
            new Error(mode === "readonly" ? "IndexedDB read failed" : "IndexedDB write failed"),
        );
    });
    try {
      const [result] = await Promise.all([
        run({
          projects: tx.objectStore(PROJECTS),
          catalog: tx.objectStore(CATALOG),
          state: tx.objectStore(STATE),
        }),
        completed,
      ]);
      return result;
    } catch (error) {
      abort();
      throw error;
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  } finally {
    db.close();
  }
}

// 画面遷移直前の書き込みと直後の復元を同じ順に処理する。1件失敗しても後続は実行する。
let queue = Promise.resolve();
function enqueue<T>(run: () => Promise<T>) {
  const result = queue.then(run);
  queue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function list(catalog: IDBObjectStore) {
  return read(catalog.getAll()).then((value) =>
    entrySchema
      .array()
      .parse(value)
      .sort((a, b) => b.updatedAt - a.updatedAt),
  );
}

export function listStudioDrafts() {
  return enqueue(() => transact("readonly", ({ catalog }) => list(catalog)));
}

export function loadStudioLibrary(id?: string, signal?: AbortSignal): Promise<StudioLibrary> {
  return enqueue(() =>
    transact(
      id ? "readwrite" : "readonly",
      async ({ projects, catalog, state }) => {
        const [entries, key] = await Promise.all([list(catalog), id ?? read(state.get(ACTIVE))]);
        if (key === undefined && entries.length === 0)
          return { entries, project: null, revision: 0 };
        const item = entries.find((entry) => entry.id === key);
        let project: StudioProject;
        if (!item) {
          if (id) throw new Error("Studio draft not found.");
          return { entries, project: null, revision: 0, unreadable: true };
        }
        const data = await read(projects.get(item.id));
        try {
          project = restoreProject(data);
          if (project.id !== item.id) throw new Error("Studio project id mismatch.");
        } catch (error) {
          // 直前の曲が壊れていても、他のプロジェクトは一覧から選べるようにする。
          if (id) throw error;
          return { entries, project: null, revision: 0, unreadable: true };
        }
        if (id) state.put(item.id, ACTIVE);
        return { entries, project, revision: item.revision };
      },
      signal,
    ),
  );
}

export class StudioDraft {
  private entry: DraftInfo | undefined;
  private readonly originalId: string;
  constructor(project: StudioProject, revision = 0) {
    const { id, title, updatedAt } = project;
    this.originalId = id;
    if (revision) this.entry = { id, title, updatedAt, revision };
  }

  get id() {
    return this.entry?.id ?? this.originalId;
  }
  get copied() {
    return this.id !== this.originalId;
  }

  save(project: StudioProject) {
    return enqueue(async () => {
      if (project.id !== this.originalId) throw new Error("Different Studio project.");
      const snapshot = snapshotProject(project);
      const entry = await transact("readwrite", async ({ projects, catalog, state }) => {
        const current = entrySchema.optional().parse(await read(catalog.get(this.id)));
        // 別タブの更新や削除と競合した場合は、編集中の内容を独立した下書きに分ける。
        const fork = current?.revision !== this.entry?.revision;
        const id = fork ? createStudioId("proj") : this.id;
        const updatedAt = Date.now();
        const next: DraftInfo = {
          id,
          title: project.title,
          updatedAt,
          revision: fork ? 1 : (current?.revision ?? 0) + 1,
        };
        const data = { ...snapshot, id, updatedAt };
        if (fork || !current) projects.add(data, id);
        else projects.put(data, id);
        catalog.put(next, id);
        state.put(id, ACTIVE);
        return next;
      });
      this.entry = entry;
      return entry;
    });
  }

  remove(signal?: AbortSignal) {
    return enqueue(() =>
      transact(
        "readwrite",
        async ({ projects, catalog, state }) => {
          const entries = await list(catalog);
          const current = entries.find((item) => item.id === this.id);
          if (!current || current.revision !== this.entry?.revision)
            throw new Error("Studio draft has changed.");
          projects.delete(current.id);
          catalog.delete(current.id);
          const remaining = entries.filter((item) => item.id !== current.id);
          if (remaining.length) state.put(remaining[0].id, ACTIVE);
          else state.delete(ACTIVE);
          return remaining;
        },
        signal,
      ),
    );
  }
}
