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
    let scrolledAway: HTMLElement | null = null;
    const focusedControl = () => {
      const target = document.activeElement;
      return target instanceof HTMLElement &&
        !target.closest("dialog") &&
        target.matches(
          ".song a, .song .more, .pageControls button, .feedAbout a, .comments > h2, .related > h2",
        )
        ? target
        : null;
    };
    const rememberScroll = () => {
      if (frame) return;
      const target = focusedControl();
      const bounds = target?.getBoundingClientRect();
      scrolledAway = bounds && (bounds.bottom <= 0 || bounds.top >= innerHeight) ? target : null;
    };
    const revealAfterResize = () => {
      const target = focusedControl();
      if (!target || target === scrolledAway) return;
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
    window.addEventListener("resize", revealAfterResize);
    document.addEventListener("scrollend", rememberScroll);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", revealAfterResize);
      document.removeEventListener("scrollend", rememberScroll);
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
