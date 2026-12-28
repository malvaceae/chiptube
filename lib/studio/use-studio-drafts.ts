"use client";

import { useState, useLayoutEffect, useEffect, useRef, useCallback } from "react";
import type { StudioProject } from "./project";
import { StudioDraft, type StudioLibrary, type DraftInfo, listStudioDrafts } from "./storage";

interface PendingSave {
  project: StudioProject;
  draft: StudioDraft;
  request?: Promise<boolean>;
}

export function useStudioDrafts(
  library: StudioLibrary | null,
  project: StudioProject,
  edited: boolean,
) {
  const [canSave, setCanSave] = useState(library !== null && !library.unreadable);
  const [draft, setDraft] = useState(() => new StudioDraft(project, library?.revision));
  const [entries, setEntries] = useState(library?.entries ?? []);
  const pending = useRef<PendingSave | null>(null);
  const [lastSave, setLastSave] = useState<{ project: StudioProject; ok: boolean } | null>(
    library?.project ? { project, ok: true } : null,
  );
  const saved = lastSave?.project === project ? lastSave.ok : null;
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
    setDraft(new StudioDraft(next, revision));
    setLastSave(revision ? { project: next, ok: true } : null);
    if (catalog) {
      setCanSave(true);
      setEntries(catalog);
      setListFailed(false);
    }
  }, []);

  const flush = useCallback(() => {
    const item = pending.current;
    if (!item) return Promise.resolve(true);
    if (item.request) return item.request;
    setLastSave(null);
    item.request = item.draft.save(item.project).then(
      (entry) => {
        if (pending.current === item) {
          pending.current = null;
          setLastSave({ project: item.project, ok: true });
          setEntries((list) => [entry, ...list.filter((e) => e.id !== entry.id)]);
          if (item.draft.copied) refresh();
        }
        return true;
      },
      () => {
        item.request = undefined;
        if (pending.current === item) setLastSave({ project: item.project, ok: false });
        return false;
      },
    );
    return item.request;
  }, [refresh]);

  useLayoutEffect(() => {
    if (!canSave || !edited || persisted) {
      pending.current = null;
      return;
    }
    // 書き込み中にUndoで保存済みのオブジェクトへ戻った場合も、最後の操作を必ず書く。
    pending.current = { project, draft };
    const timer = setTimeout(() => void flush(), 400);
    return () => clearTimeout(timer);
  }, [canSave, draft, edited, flush, persisted, project]);

  useEffect(() => {
    const hide = () => {
      if (document.visibilityState === "hidden") void flush();
    };
    const unload = (event: BeforeUnloadEvent) => {
      if (!pending.current && (canSave || !edited)) return;
      void flush();
      event.preventDefault();
      event.returnValue = true;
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

  useLayoutEffect(
    () => () => {
      void flush().then((ok) => {
        if (!ok) console.warn("Failed to save the Studio draft on navigation.");
      });
    },
    [flush],
  );

  return {
    canSave,
    entries,
    draft,
    activate,
    saved,
    saving: canSave && edited && saved === null,
    flush,
    listFailed,
  };
}
