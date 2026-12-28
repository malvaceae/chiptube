"use client";

import { Suspense } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "@/components/ui/icon";
import { t } from "@/lib/i18n";
import { AccountMenu } from "./account-menu";
import { Brand } from "./brand";
import { HeaderSearch } from "./header-search";
import { useLocale } from "./preferences";

export function SiteHeader() {
  const pathname = usePathname();
  const locale = useLocale();
  return (
    <header className="site-header">
      <div className="page-frame header-row">
        <Brand current={pathname === "/"} />
        <nav>
          <Link href="/studio" className="studio-link">
            <Icon name="studio" size={16} />
            {t(locale, "navStudio")}
          </Link>
        </nav>
        <Suspense fallback={<div className="flex-1" />}>
          <HeaderSearch key={pathname} />
        </Suspense>
        <div className="header-actions">
          <Link
            href="/upload"
            aria-label={t(locale, "navUpload")}
            title={t(locale, "navUpload")}
            aria-current={pathname === "/upload" ? "page" : undefined}
            className="button upload-link"
          >
            <Icon name="upload" size={17} />
            <span>{t(locale, "navUpload")}</span>
          </Link>
          <AccountMenu key={pathname} />
        </div>
      </div>
    </header>
  );
}
