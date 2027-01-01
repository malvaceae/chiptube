"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { usePathname, useSearchParams, useSelectedLayoutSegments } from "next/navigation";
import { FeedNavigation, useFeedNavigation } from "@/hooks/use-feed-navigation";
import { useWatchVisit, WatchVisit } from "@/hooks/use-watch-visit";
import { tuneIdFromQuery, watchHref } from "@/lib/tune-url";
import { Header } from "./header";

export default function SiteLayout({ children }: { children: ReactNode }) {
  const navigation = useFeedNavigation();
  const pathname = usePathname();
  const search = useSearchParams();
  // 投稿を重ねても背後の画面と入力中の検索語は変えない。
  const path =
    "/" +
    useSelectedLayoutSegments()
      .filter((s) => !s.startsWith("("))
      .join("/");
  const tuneId = path === "/watch" ? tuneIdFromQuery(search.getAll("v")) : null;
  const destination = tuneId ? watchHref(tuneId) : path;
  const [current, setCurrent] = useState(destination);
  const overlay = pathname === "/upload" && path !== "/upload";
  if (!overlay && current !== destination) setCurrent(destination);
  const visit = useWatchVisit(current);
  const previous = useRef(current);
  useEffect(() => {
    let frame = 0;
    let scrolledAway = false;
    const reveal = (event: Event) => {
      if (event.type === "focusin") scrolledAway = false;
      if (event.type === "resize" && scrolledAway) return;
      const target = document.activeElement;
      if (
        !(target instanceof HTMLElement) ||
        target.closest("dialog") ||
        !target.matches(
          ".song a, .song .more, .pageControls button, .feedAbout a, .comments > h2, .related > h2",
        )
      )
        return;
      // 手動で画面外に送った操作は、次のサイズ変更でも追いかけない。
      if (event.type === "scrollend") {
        if (frame) return;
        const bounds = target.getBoundingClientRect();
        scrolledAway = bounds.bottom <= 0 || bounds.top >= innerHeight;
        return;
      }
      // 履歴のスクロール復元と再取得後のDOM更新が終わってから、隠れた操作だけを戻す。
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (document.activeElement !== target) return;
        const bounds = target.getBoundingClientRect();
        const top = document.querySelector(".top")?.getBoundingClientRect().bottom ?? 0;
        const bottom = document.querySelector(".dock")?.getBoundingClientRect().top ?? innerHeight;
        const style = getComputedStyle(target);
        const ring = Math.max(0, parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset));
        const above = top + ring - bounds.top;
        const below = bounds.bottom + ring - bottom;
        if (above > 0 && below <= 0) window.scrollBy(0, -above);
        else if (below > 0 && above <= 0) window.scrollBy(0, below);
      });
    };
    window.addEventListener("resize", reveal);
    document.addEventListener("focusin", reveal);
    document.addEventListener("scrollend", reveal);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", reveal);
      document.removeEventListener("focusin", reveal);
      document.removeEventListener("scrollend", reveal);
    };
  }, []);
  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = current;
    if (current === from || current === "/upload" || from === "/upload") return;
    document.getElementById("body")?.focus({ preventScroll: true });
  }, [current]);
  return (
    <FeedNavigation value={navigation}>
      <Header key={current} home={path === "/"} />
      <WatchVisit value={visit}>{children}</WatchVisit>
    </FeedNavigation>
  );
}
