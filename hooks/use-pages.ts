"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { appendPost, mergePage, type LoadedPage } from "@/lib/pages";
import type { Page } from "cdk-blocks";
import { useCurrentUser } from "./use-current-user";
import type { PageCursor } from "@/lib/validation/schemas";
export function usePages<T extends { id: string }>(
  initial: Page<T> | null,
  fetchPage: (cursor?: PageCursor) => Promise<Page<T>>,
  enabled = true,
) {
  const { recheckAccount } = useCurrentUser();
  const [page, setPage] = useState<LoadedPage<T> | null>(initial);
  const revision = useRef(0);
  const [reset, setReset] = useState(0);
  const reload = () => {
    revision.current++;
    setPage(null);
    setFailed(false);
    setLoading(true);
    setReset((value) => value + 1);
  };
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(!initial);
  const [source, setSource] = useState(initial);
  if (source !== initial) {
    setSource(initial);
    setPage(initial);
    setFailed(false);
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
    fetchFirst().then(
      (result) => {
        if (active && request === revision.current) {
          setPage(result);
          setLoading(false);
        }
      },
      (error) => {
        if (active && request === revision.current) {
          recheckAccount(error);
          setFailed(true);
          setLoading(false);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [enabled, initial, reset, recheckAccount]);

  const more = async () => {
    if (loading || page?.next === null) return;
    const request = revision.current;
    setLoading(true);
    setFailed(false);
    try {
      const result = await fetchPage(page?.next);
      if (request === revision.current) setPage((prev) => mergePage(prev, result));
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
