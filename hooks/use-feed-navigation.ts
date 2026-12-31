"use client";

import { useRouter } from "next/navigation";
import { createContext, startTransition, useOptimistic } from "react";
import { feedHref, type TuneFilters } from "@/lib/tune-search";

export function useFeedNavigation() {
  const router = useRouter();
  // URLの確定を待つ間だけ、ヘッダーと一覧で最後に選んだ条件を共有する。
  const [pending, select] = useOptimistic<TuneFilters | null>(null);
  const [updating, setUpdating] = useOptimistic(false);
  function navigate(filters: TuneFilters) {
    startTransition(() => {
      select(filters);
      setUpdating(true);
      router.push(feedHref(filters));
    });
  }
  function interrupt() {
    // カードから別のページへ移る間は選択条件を保ち、一覧の待機通知だけを止める。
    if (updating) startTransition(() => setUpdating(false));
  }
  return { pending, updating, navigate, interrupt };
}

export const FeedNavigation = createContext<ReturnType<typeof useFeedNavigation> | null>(null);
