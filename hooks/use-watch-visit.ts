import { createContext, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { tuneIdFromQuery, watchHref } from "@/lib/tune-url";
import { useCurrentUser } from "./use-current-user";

export const WatchVisit = createContext<(id: string, accountId: string | null) => boolean>(
  () => false,
);

// 投稿ダイアログやアカウント切り替えで作品の子要素が再生成されても、同じ遷移として扱う。
export function useWatchVisit(destination: string) {
  const visit = useRef({ destination, pending: true });
  const session = useCurrentUser();
  const current = useRef(session);
  useLayoutEffect(() => {
    if (visit.current.destination !== destination) visit.current = { destination, pending: true };
    current.current = session;
  }, [destination, session]);
  useEffect(() => {
    function restored(event: PageTransitionEvent) {
      // BFCacheから戻ると、遷移先を保ったまま本人確認と詳細取得がやり直される。
      if (event.persisted && window.location.pathname === "/watch") visit.current.pending = true;
    }
    window.addEventListener("pageshow", restored);
    return () => window.removeEventListener("pageshow", restored);
  }, []);
  return useCallback((id: string, accountId: string | null) => {
    if (!visit.current.pending || visit.current.destination !== watchHref(id)) return false;
    visit.current.pending = false;
    const { user, loading, problem, isCurrentAccount } = current.current;
    const url = new URL(window.location.href);
    return (
      url.pathname === "/watch" &&
      tuneIdFromQuery(url.searchParams.getAll("v")) === id &&
      document.visibilityState === "visible" &&
      !("prerendering" in document && document.prerendering) &&
      !loading &&
      !problem &&
      !user?.deleting &&
      (user?.id ?? null) === accountId &&
      isCurrentAccount()
    );
  }, []);
}
