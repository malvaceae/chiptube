"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { appendPost, mergePage, type InitialPage, type LoadedPage } from "@/lib/pages";
import type { Page } from "cdk-blocks";
import { useCurrentUser } from "./use-current-user";
import type { PageCursor } from "@/lib/validation/schemas";
export function usePages<T extends { id: string }>(
  initial: InitialPage<T> | null,
  fetchPage: (cursor?: PageCursor) => Promise<Page<T>>,
  enabled = true,
) {
  const { recheckAccount } = useCurrentUser();
  const initialFailed = initial !== null && "failed" in initial;
  const first = initialFailed ? null : initial;
  const [page, setPage] = useState<LoadedPage<T> | null>(first);
  const revision = useRef(0);
  const [reset, setReset] = useState(0);
  const reload = () => {
    revision.current++;
    setPage(null);
    setFailed(false);
    setLoading(true);
    setReset((value) => value + 1);
  };
  const [failed, setFailed] = useState(initialFailed);
  const [loading, setLoading] = useState(!initial);
  const [source, setSource] = useState(initial);
  if (source !== initial) {
    setSource(initial);
    setPage(first);
    setFailed(initialFailed);
    setLoading(!initial);
    setReset(0);
  }
  useLayoutEffect(() => {
    revision.current++;
  }, [initial]);
  const fetchFirst = useEffectEvent(() => fetchPage());
  useEffect(() => {
    if ((initial && !reset) || !enabled) return;
    const request = revision.current;
    let active = true;
    const current = () => active && request === revision.current;
    async function load() {
      // Strict Modeで直後に破棄されるEffectからは取得しない。
      await Promise.resolve();
      if (!current()) return;
      try {
        const result = await fetchFirst();
        if (current()) setPage(result);
      } catch (error) {
        if (!current()) return;
        recheckAccount(error);
        setFailed(true);
      } finally {
        if (current()) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [enabled, initial, reset, recheckAccount]);

  const more = async () => {
    if (loading || page?.next === null) return;
    const request = revision.current;
    setLoading(true);
    // 初回の自動取得と区別できるよう、最初のページの失敗は再試行中も保持する。
    if (page) setFailed(false);
    try {
      const result = await fetchPage(page?.next);
      if (request === revision.current) {
        setFailed(false);
        setPage((prev) => mergePage(prev, result));
      }
    } catch (error) {
      if (request === revision.current) {
        recheckAccount(error);
        setFailed(true);
      }
    } finally {
      if (request === revision.current) setLoading(false);
    }
  };

  const invalidate = () => {
    revision.current++;
    setLoading(false);
  };
  const append = (item: T) => {
    invalidate();
    setPage((prev) => (prev ? appendPost(prev, item) : prev));
  };
  const update = (change: (items: T[]) => T[]) => {
    if (!page) return reload();
    invalidate();
    setPage((prev) => {
      if (!prev) return prev;
      const items = change(prev.items);
      const posted = prev.posted && change(prev.posted);
      const before = prev.items.length + (prev.posted?.length ?? 0);
      const after = items.length + (posted?.length ?? 0);
      return {
        ...prev,
        items,
        posted,
        total: prev.total === null ? null : Math.max(after, prev.total + after - before),
      };
    });
  };

  return {
    page,
    items: page?.posted ? [...page.items, ...page.posted] : (page?.items ?? []),
    append,
    reload,
    total: page?.total,
    update,
    controls: { loading, failed, available: Boolean(page?.next), more },
    loading: !page && loading,
    failed: !page && failed,
  };
}
