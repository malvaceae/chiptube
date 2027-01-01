"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { useLocale } from "@/hooks/use-preferences";
import { fixedCopy, profileCopy, websiteJsonLd, type FixedPage } from "@/lib/page-metadata";

type Props =
  | { path?: string; page: FixedPage; query?: string }
  | {
      path: string;
      profile: Parameters<typeof profileCopy>[0];
    };

export function PageCopy(props: Props) {
  const locale = useLocale();
  const pathname = usePathname();
  const active =
    props.path === undefined
      ? pathname !== "/upload"
      : props.path.toLowerCase() === pathname.toLowerCase();
  const { title, description } =
    "profile" in props
      ? profileCopy(props.profile, locale)
      : fixedCopy(props.page, locale, props.query);

  useEffect(() => {
    if (!active) return;
    const head = document.head;
    const update = () => {
      const node = head.querySelector("title");
      if (node && node.textContent !== title) node.textContent = title;
      for (const selector of ['meta[name="description"]', 'meta[property="og:description"]']) {
        const meta = head.querySelector<HTMLMetaElement>(selector);
        if (meta && meta.content !== description) meta.content = description;
      }
      const og = head.querySelector<HTMLMetaElement>('meta[property="og:title"]');
      if (og && og.content !== title) og.content = title;
    };
    // Next.jsが遷移後にメタデータを差し替えたり、ストリーミングで追加したりする。
    const observer = new MutationObserver(update);
    observer.observe(head, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["content"],
    });
    update();
    return () => observer.disconnect();
  }, [active, title, description]);
  return null;
}

export function WebsiteJsonLd() {
  const pathname = usePathname();
  if (pathname !== "/") return null;
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: websiteJsonLd }} />;
}
