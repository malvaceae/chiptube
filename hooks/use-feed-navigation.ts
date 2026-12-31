"use client";

import { useRouter } from "next/navigation";
import { createContext, startTransition, useOptimistic, useState } from "react";
import { feedHref, type TuneFilters } from "@/lib/tune-search";

export function useFeedNavigation() {
  const router = useRouter();
  // URLの確定を待つ間だけ、ヘッダーと一覧で最後に選んだ条件を共有する。
  const [pending, select] = useOptimistic<TuneFilters | null>(null);
  const [openingTune, setOpeningTune] = useState(false);
  function navigate(filters: TuneFilters) {
    startTransition(() => {
      select(filters);
      router.push(feedHref(filters));
    });
  }
  return {
    pending,
    navigate,
    updating: pending !== null && !openingTune,
    setOpeningTune: pending ? setOpeningTune : undefined,
  };
}

export const FeedNavigation = createContext<ReturnType<typeof useFeedNavigation> | null>(null);
