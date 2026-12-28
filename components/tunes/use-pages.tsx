"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { appendPost, mergePage, type LoadedPage } from "@/lib/pages";
import type { Page } from "cdk-blocks";
import type { PageCursor } from "@/lib/validation/schemas";
import { useLocale } from "@/components/shell/preferences";
import { t } from "@/lib/i18n";

export function usePages<T extends { id: string }>(
  initial: Page<T> | null,
  fetchPage: (cursor?: PageCursor) => Promise<Page<T>>,
  enabled = true,
) {
  const locale = useLocale();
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
      () => {
        if (active && request === revision.current) {
          setFailed(true);
          setLoading(false);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [enabled, initial, reset]);

  const more = async () => {
    if (loading || page?.next === null) return;
    const request = revision.current;
    setLoading(true);
    setFailed(false);
    try {
      const result = await fetchPage(page?.next);
      if (request === revision.current) setPage((prev) => mergePage(prev, result));
    } catch {
      if (request === revision.current) setFailed(true);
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

  const controls = (failed || page?.next) && (
    <div className="flex justify-center gap-2 pt-1">
      {failed && <output>{t(locale, "errorHeading")}</output>}
      <button
        type="button"
        disabled={loading}
        onClick={() => void more()}
        className="cursor-pointer rounded-control border border-border bg-surface px-5 py-2 text-xs font-medium text-text transition-colors hover:border-accent/60 disabled:opacity-50"
      >
        {loading ? t(locale, "loading") : failed ? t(locale, "tryAgain") : t(locale, "loadMore")}
      </button>
    </div>
  );

  return {
    items: page?.posted ? [...page.items, ...page.posted] : (page?.items ?? []),
    append,
    reload,
    total: page?.total,
    update,
    controls,
    loading: !page && loading,
    failed: !page && failed,
  };
}
