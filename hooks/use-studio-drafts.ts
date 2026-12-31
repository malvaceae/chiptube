"use client";

import { useEffectEvent, useState, useLayoutEffect, useEffect, useRef, useCallback } from "react";
import type { StudioProject } from "@/lib/studio/project";
import type { WorkspaceDrafts } from "@/lib/studio/entry";
import {
  StudioDraft,
  type DraftInfo,
  type DraftSave,
  draftSaveStatus,
  listStudioDrafts,
  loadStudioLibrary,
} from "@/lib/studio/storage";

interface PendingSave {
  project: StudioProject;
  draft: StudioDraft;
  writable: boolean;
  request?: Promise<boolean>;
}

// アプリ内の別画面から戻ったとき、書けなかった最後の編集を同じタブ内で再試行する。
let interrupted: PendingSave | null = null;
function guard(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = true;
}
function forget(item: PendingSave) {
  if (interrupted !== item) return;
  interrupted = null;
  window.removeEventListener("beforeunload", guard);
}

export async function restoreWorkspace(): Promise<WorkspaceDrafts> {
  const item = interrupted;
  if (!item || (await item.request)) return loadStudioLibrary();
  let entries: DraftInfo[] = [];
  let unreadable = false;
  try {
    if (item.writable) entries = await listStudioDrafts();
    else {
      const last = await loadStudioLibrary();
      entries = last.entries;
      unreadable = Boolean(last.unreadable);
    }
  } catch {
    unreadable = !item.writable;
  }
  return { project: item.project, entries, revision: 0, recovery: item.draft, unreadable };
}

export function useStudioDrafts(
  library: WorkspaceDrafts | null,
  project: StudioProject,
  edited: boolean,
  closeRecording: () => StudioProject | null,
) {
  const [canSave, setCanSave] = useState(library !== null && !library.unreadable);
  // 別タブと保存が競合して下書きIDが変わっても、開いている編集画面は維持する。
  const [{ draft, editorKey }, setActive] = useState(() => ({
    draft: library?.recovery ?? new StudioDraft(project, library?.revision),
    editorKey: 0,
  }));
  const [entries, setEntries] = useState(library?.entries ?? []);
  const pending = useRef<PendingSave | null>(null);
  const [lastSave, setLastSave] = useState<DraftSave | null>(
    library?.project && !library.recovery ? { project, status: "saved" } : null,
  );
  const { saved, saveWarning } = draftSaveStatus(project, lastSave);
  const persisted = saved === true;
  const [listFailed, setListFailed] = useState(false);

  const refresh = useCallback(() => {
    void listStudioDrafts().then(
      (items) => {
        setEntries(items);
        setListFailed(false);
      },
      () => setListFailed(true),
    );
  }, []);

  const activate = useCallback((next: StudioProject, revision = 0, catalog?: DraftInfo[]) => {
    pending.current = null;
    const draft = new StudioDraft(next, revision);
    setActive(({ editorKey }) => ({ draft, editorKey: editorKey + 1 }));
    setLastSave(revision ? { project: next, status: "saved" } : null);
    if (catalog) {
      setCanSave(true);
      setEntries(catalog);
      setListFailed(false);
    }
  }, []);

  const flush = useCallback(() => {
    const item = pending.current;
    if (!item || !item.writable) return Promise.resolve(true);
    if (item.request) return item.request;
    setLastSave((last) =>
      last && last.status !== "saved" ? { project: item.project, status: "retrying" } : null,
    );
    item.request = item.draft.save(item.project).then(
      (entry) => {
        if (pending.current === item) {
          pending.current = null;
          setLastSave({ project: item.project, status: "saved" });
          setEntries((list) => [entry, ...list.filter((e) => e.id !== entry.id)]);
          if (item.draft.copied) refresh();
        }
        return true;
      },
      () => {
        item.request = undefined;
        if (pending.current === item) setLastSave({ project: item.project, status: "failed" });
        return false;
      },
    );
    return item.request;
  }, [refresh]);

  useLayoutEffect(() => {
    if (!edited || persisted) {
      pending.current = null;
      return;
    }
    // 書き込み中にUndoで保存済みのオブジェクトへ戻った場合も、最後の操作を必ず書く。
    pending.current = { project, draft, writable: canSave };
    if (!canSave) return;
    const timer = setTimeout(() => void flush(), 400);
    return () => clearTimeout(timer);
  }, [canSave, draft, edited, flush, persisted, project]);

  useEffect(() => {
    const hide = () => {
      if (document.visibilityState === "hidden") void flush();
    };
    const unload = (event: BeforeUnloadEvent) => {
      if (!pending.current) return;
      void flush();
      guard(event);
    };
    window.addEventListener("beforeunload", unload);
    document.addEventListener("visibilitychange", hide);
    if (canSave) window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("beforeunload", unload);
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("focus", refresh);
    };
  }, [canSave, edited, flush, refresh]);

  const finishOnExit = useEffectEvent(() => {
    const final = closeRecording();
    if (final) pending.current = { project: final, draft, writable: canSave };
  });
  useLayoutEffect(() => {
    if (interrupted && library?.recovery === interrupted.draft) forget(interrupted);
    return () => {
      finishOnExit();
      const item = pending.current;
      if (!item) return;
      interrupted = item;
      window.addEventListener("beforeunload", guard);
      if (item.writable)
        void flush().then((ok) => {
          if (ok) forget(item);
        });
    };
  }, [flush, library]);

  return {
    canSave,
    entries,
    draft,
    editorKey,
    activate,
    saved,
    saveWarning,
    saving: canSave && edited && saved === null,
    flush,
    listFailed,
  };
}
