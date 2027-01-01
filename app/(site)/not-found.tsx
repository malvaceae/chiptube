"use client";
import type { ReactNode } from "react";
import Link from "next/link";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";

export default function NotFoundMessage({ children }: { children?: ReactNode }) {
  const locale = useLocale();
  return (
    <main id="body" className="frame empty" tabIndex={-1}>
      <h1>{t(locale, "pageMissing")}</h1>
      <Link className="primary" href="/">
        {t(locale, "backToHome")}
      </Link>
      {children}
    </main>
  );
}
