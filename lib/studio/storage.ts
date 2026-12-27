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
    request.onerror = () => reject(request.error ?? new Error("Failed to open IndexedDB"));
  });
}

export async function loadStudioProjectFromDb(): Promise<StudioProject | null> {
  if (typeof indexedDB === "undefined") return null;
  try {
    const db = await openStudioDb();
    const project = await new Promise<StudioProject | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(DEFAULT_KEY);
      req.onsuccess = () => resolve((req.result as StudioProject | undefined) ?? null);
      req.onerror = () => reject(req.error ?? new Error("IndexedDB read failed"));
    });
    if (project) {
      // ポートやバンクを保存していない下書きでは、10チャンネルだけがドラムだった。
      for (const track of project.tracks) {
        track.port ??= 0;
        track.bank ??= 0;
        track.isDrum ??= track.channel === GM_DRUM_CHANNEL;
      }
    }
    return project;
  } catch {
    return null;
  }
}

export async function saveStudioProjectToDb(project: StudioProject): Promise<boolean> {
  if (typeof indexedDB === "undefined") return false;
  try {
    const db = await openStudioDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(project, DEFAULT_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB write failed"));
    });
    return true;
  } catch {
    return false;
  }
}
