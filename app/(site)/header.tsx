"use client";

import Link from "next/link";
import { useLayoutEffect, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { Logo } from "@/components/shell/logo";
import { AccountMenu } from "@/components/shell/account-menu";
import { Icon } from "@/components/ui/icon";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { Search } from "./search";

function watchHeader(frame: HTMLDivElement) {
  const logo = frame.querySelector<HTMLElement>(".logo")!;
  const width = (selector: string) => frame.querySelector(selector)!.getBoundingClientRect().width;
  function fitLogo() {
    if (!logo.offsetWidth) return;
    const s = getComputedStyle(frame);
    const room =
      frame.clientWidth -
      parseFloat(s.paddingLeft) -
      parseFloat(s.paddingRight) -
      2 * parseFloat(s.columnGap) -
      width("nav") -
      width(".end");
    const full =
      width(".logo svg") + parseFloat(getComputedStyle(logo).columnGap) + width(".logo span");
    logo.classList.toggle("mark", room < full);
  }
  const observer = new ResizeObserver(fitLogo);
  observer.observe(frame);
  for (const node of frame.querySelectorAll(".logo span,.logo svg,nav,.end"))
    observer.observe(node);
  fitLogo();
  return () => observer.disconnect();
}

export function Header() {
  const frame = useRef<HTMLDivElement>(null);
  const pathname = usePathname();
  const home = pathname === "/";
  const params = useSearchParams();
  const locale = useLocale();
  useLayoutEffect(() => watchHeader(frame.current!), []);
  return (
    <header className="top">
      <div className="frame line" ref={frame}>
        <Logo home={home} />
        <nav aria-label={t(locale, "mainNav")}>
          <Link href="/studio" className="gotoStudio">
            <Icon name="studio" size={16} />
            Studio
          </Link>
        </nav>
        <Search
          key={pathname + "?" + params.toString()}
          query={home ? (params.get("q") ?? "") : ""}
          tags={home ? params.getAll("tag") : []}
          sort={home ? params.get("sort") : null}
        >
          <Link className="minor" href="/upload" aria-label={t(locale, "uploadMidiCta")}>
            <Icon name="up" size={17} />
            <span>{t(locale, "navUpload")}</span>
          </Link>
          <AccountMenu />
        </Search>
      </div>
    </header>
  );
}
