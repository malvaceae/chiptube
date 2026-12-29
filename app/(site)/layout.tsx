"use client";

import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { usePathname, useSelectedLayoutSegments } from "next/navigation";
import { FeedNavigation, useFeedNavigation } from "@/hooks/use-feed-navigation";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { Header } from "./header";

export default function SiteLayout({ children }: { children: ReactNode }) {
  const navigation = useFeedNavigation();
  const locale = useLocale();
  const pathname = usePathname();
  // メニューで言語を変えたときはサーバーのメタデータが再取得されない。
  useEffect(() => {
    const title = document.head.querySelector("title");
    if (title && (pathname === "/settings" || pathname === "/upload"))
      title.textContent =
        t(locale, pathname === "/upload" ? "uploadMidiCta" : "navSettings") + " | ChipTube";
  }, [locale, pathname]);
  // 投稿を重ねても背後の画面と入力中の検索語は変えない。
  const path =
    "/" +
    useSelectedLayoutSegments()
      .filter((s) => !s.startsWith("("))
      .join("/");
  const previous = useRef(path);
  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = path;
    if (path === from || path === "/upload" || from === "/upload") return;
    document.getElementById("body")?.focus({ preventScroll: true });
  }, [path]);
  return (
    <FeedNavigation value={navigation}>
      <Header key={path} home={path === "/"} />
      {children}
    </FeedNavigation>
  );
}
