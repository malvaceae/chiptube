"use client";

import { Suspense } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "@/components/ui/icon";
import { t } from "@/lib/i18n";
import { AccountMenu } from "./account-menu";
import { BrandIcon } from "./brand";
import { HeaderSearch } from "./header-search";
import { useLocale } from "./preferences";

export function SiteHeader() {
  const pathname = usePathname();
  const locale = useLocale();
  const studio = pathname === "/studio";
  return (
    <header className="sticky top-0 z-30 border-b border-border bg-surface">
      <nav className={`header-row ${studio ? "header-studio" : ""}`}>
        <Link
          href="/"
          aria-label="ChipTube"
          aria-current={pathname === "/" ? "page" : undefined}
          className="header-brand"
        >
          <BrandIcon className="h-full w-7 shrink-0" />
          <span className="flex h-full shrink-0 items-center">
            <span className="wordmark">ChipTube</span>
          </span>
        </Link>
        <Link
          href="/studio"
          aria-current={studio ? "page" : undefined}
          className={`button shrink-0 px-2 max-[22rem]:pr-1 ${studio ? "text-accent" : "button-quiet"}`}
        >
          {t(locale, "navStudio")}
        </Link>
        <Suspense fallback={<div className="flex-1" />}>
          <HeaderSearch key={pathname} />
        </Suspense>
        <Link
          href="/upload"
          aria-label={t(locale, "navUpload")}
          title={t(locale, "navUpload")}
          aria-current={pathname === "/upload" ? "page" : undefined}
          className="button button-icon button-quiet md:px-3"
        >
          <Icon name="upload" />
          <span className="hidden md:inline">{t(locale, "navUpload")}</span>
        </Link>
        <AccountMenu key={pathname} />
      </nav>
    </header>
  );
}
