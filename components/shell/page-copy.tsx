"use client";

import { useLayoutEffect } from "react";
import { usePathname } from "next/navigation";
import { useLocale } from "@/hooks/use-preferences";
import { fixedCopy, profileCopy, websiteJsonLd, type FixedPage } from "@/lib/page-metadata";

type Props =
  | { path?: string; page: FixedPage; query?: string; privateWatch?: boolean }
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

  const privateWatch = "privateWatch" in props && props.privateWatch;
  useLayoutEffect(() => {
    if (!active) return;
    const head = document.head;
    const hidden = new Map<Element, Map<string, string>>();
    const robots = document.createElement("meta");
    robots.name = "robots";
    robots.content = "noindex, nofollow";
    const update = () => {
      if (privateWatch) {
        for (const node of head.querySelectorAll(
          'link[rel="canonical"], meta[property^="og:"], meta[name^="twitter:"], meta[property^="twitter:"], meta[property^="music:"]',
        )) {
          const attributes = hidden.get(node) ?? new Map<string, string>();
          for (const name of ["rel", "href", "property", "name", "content"]) {
            const value = node.getAttribute(name);
            if (value === null) continue;
            attributes.set(name, value);
            node.removeAttribute(name);
          }
          hidden.set(node, attributes);
        }
        const otherRobots = Array.from(head.querySelectorAll('meta[name="robots"]')).find(
          (node) => node !== robots,
        );
        if (otherRobots?.getAttribute("content")?.includes("noindex")) robots.remove();
        else if (!robots.isConnected) head.append(robots);
      }
      const node = head.querySelector("title");
      if (node && node.textContent !== title) node.textContent = title;
      for (const [selector, content] of [
        ['meta[name="description"]', description],
        ['meta[property="og:description"]', description],
        ['meta[name="twitter:description"]', description],
        ['meta[property="og:title"]', title],
        ['meta[name="twitter:title"]', title],
      ]) {
        const meta = head.querySelector<HTMLMetaElement>(selector);
        if (meta && meta.content !== content) meta.content = content;
      }
    };
    // Next.jsが遷移後にメタデータを差し替えたり、ストリーミングで追加したりする。
    const observer = new MutationObserver(update);
    observer.observe(head, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["content", "rel", "property", "name", "href"],
    });
    update();
    return () => {
      observer.disconnect();
      robots.remove();
      // Reactが管理する要素は残し、次の画面で再利用される属性を戻す。
      for (const [node, attributes] of hidden) {
        for (const [name, value] of attributes) {
          if (node.isConnected && !node.hasAttribute(name)) node.setAttribute(name, value);
        }
      }
    };
  }, [active, title, description, privateWatch]);
  return null;
}

export function WebsiteJsonLd() {
  const pathname = usePathname();
  if (pathname !== "/") return null;
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: websiteJsonLd }} />;
}
