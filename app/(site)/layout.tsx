"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { usePathname, useSearchParams, useSelectedLayoutSegments } from "next/navigation";
import { FeedNavigation, useFeedNavigation } from "@/hooks/use-feed-navigation";
import { useLocale } from "@/hooks/use-preferences";
import { useWatchVisit, WatchVisit } from "@/hooks/use-watch-visit";
import { t, type MessageKey } from "@/lib/i18n";
import { tuneIdFromQuery, watchHref } from "@/lib/tune-url";
import { Header } from "./header";

const pageTitles = new Map<string, MessageKey>([
  ["/settings", "navSettings"],
  ["/upload", "uploadMidiCta"],
  ["/terms", "terms"],
  ["/privacy", "privacy"],
]);

export default function SiteLayout({ children }: { children: ReactNode }) {
  const navigation = useFeedNavigation();
  const locale = useLocale();
  const pathname = usePathname();
  const search = useSearchParams();
  // 言語の切り替え直後や設定タブの履歴移動では、以前の言語のメタデータが残る。
  useEffect(() => {
    const title = document.head.querySelector("title");
    const key = pageTitles.get(pathname);
    if (title && key) title.textContent = t(locale, key) + " | ChipTube";
  }, [locale, pathname, search]);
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
