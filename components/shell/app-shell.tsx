"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { t } from "@/lib/i18n";
import { SiteHeader } from "./header";
import { useLocale } from "./preferences";

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const locale = useLocale();
  const studio = pathname === "/studio";
  const catalog = pathname === "/" || pathname.startsWith("/tunes/");
  return (
    <>
      <a href="#content" className="skip-content">
        {t(locale, "skipContent")}
      </a>
      <SiteHeader />
      {studio ? (
        <main id="content" tabIndex={-1} className="flex flex-1 flex-col">
          {children}
        </main>
      ) : (
        <main id="content" tabIndex={-1} className={`page-frame flex-1 ${catalog ? "" : "py-6"}`}>
          {children}
        </main>
      )}
    </>
  );
}
