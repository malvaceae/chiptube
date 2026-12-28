import { GM_DRUM_CHANNEL } from "@/lib/midi";
import type { StudioProject } from "./project";

const DB_NAME = "chiptube-studio-v1";
const STORE_NAME = "projects";
const DEFAULT_KEY = "active-project";

function openStudioDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onblocked = () => {
      request.onsuccess = () => request.result.close();
      reject(new Error("Studio storage is blocked."));
    };
    request.onerror = () => reject(request.error ?? new Error("Failed to open IndexedDB"));
  });
}

// 画面を閉じる直前の変更も保存順に書き込み、次に開いたときはその完了を待つ。
let writes = Promise.resolve(true);

export async function loadStudioProjectFromDb(): Promise<StudioProject | null> {
  await writes;
  const db = await openStudioDb();
  try {
    const project = await new Promise<StudioProject | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(DEFAULT_KEY);
      tx.oncomplete = () => resolve((req.result as StudioProject | undefined) ?? null);
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB read failed"));
    });
    if (project) {
      if (!Array.isArray(project.tracks) || !project.tracks.length)
        throw new Error("Invalid Studio draft.");
      project.beatUnit ??= 4;
      // ポートやバンクを保存していない下書きでは、10チャンネルだけがドラムだった。
      for (const track of project.tracks) {
        track.port ??= 0;
        track.bank ??= 0;
        track.isDrum ??= track.channel === GM_DRUM_CHANNEL;
      }
    }
    return project;
  } finally {
    db.close();
  }
}

export function saveStudioProjectToDb(project: StudioProject): Promise<boolean> {
  writes = writes.then(() => writeProject(project));
  return writes;
}

async function writeProject(project: StudioProject): Promise<boolean> {
  let db: IDBDatabase | undefined;
  try {
    db = await openStudioDb();
    const tx = db.transaction(STORE_NAME, "readwrite");
    await new Promise<void>((resolve, reject) => {
      tx.objectStore(STORE_NAME).put({ ...project, updatedAt: Date.now() }, DEFAULT_KEY);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB write failed"));
    });
    return true;
  } catch {
    return false;
  } finally {
    db?.close();
  }
}
