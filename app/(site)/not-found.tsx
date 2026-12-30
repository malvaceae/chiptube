"use client";
import Link from "next/link";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";

export default function NotFoundMessage() {
  const locale = useLocale();
  return (
    <main id="body" className="frame empty" tabIndex={-1}>
      <h1>{t(locale, "pageMissing")}</h1>
      <Link className="primary" href="/">
        {t(locale, "backToHome")}
      </Link>
    </main>
  );
}
