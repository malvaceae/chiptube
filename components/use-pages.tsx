"use client";

import { useEffect, useEffectEvent, useState } from "react";
import type { Page } from "cdk-blocks";
import type { PageCursor } from "@/lib/validation/schemas";
import { useLocale } from "@/components/use-preferences";
import { t } from "@/lib/i18n";

export function usePages<T extends { id: string }>(
  initial: Page<T> | null,
  fetchPage: (cursor?: PageCursor) => Promise<Page<T>>,
  enabled = true,
) {
  const locale = useLocale();
  const [page, setPage] = useState(initial);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(!initial);
  const fetchFirst = useEffectEvent(() => fetchPage());
  useEffect(() => {
    if (initial || !enabled) return;
    let active = true;
    fetchFirst().then(
      (result) => {
        if (active) {
          setPage(result);
          setLoading(false);
        }
      },
      () => {
        if (active) {
          setFailed(true);
          setLoading(false);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [enabled, initial]);

  const more = async () => {
    if (loading || page?.next === null) return;
    setLoading(true);
    setFailed(false);
    try {
      const result = await fetchPage(page?.next);
      setPage((prev) => {
        if (!prev) return result;
        const seen = new Set(prev.items.map((item) => item.id));
        return {
          ...result,
          items: [...prev.items, ...result.items.filter((item) => !seen.has(item.id))],
        };
      });
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };

  const update = (change: (items: T[]) => T[]) => {
    setPage((prev) => {
      if (!prev) return prev;
      const items = change(prev.items);
      return {
        ...prev,
        items,
        total:
          prev.total === null
            ? null
            : Math.max(items.length, prev.total + items.length - prev.items.length),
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
    items: page?.items ?? [],
    total: page?.total,
    update,
    controls,
    loading: !page && loading,
    failed: !page && failed,
  };
}
