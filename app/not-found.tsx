"use client";
import Link from "next/link";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
export default function NotFound() {
  const locale = useLocale();
  return (
    <main className="frame empty" id="body" tabIndex={-1}>
      <h1>{t(locale, "pageMissing")}</h1>
      <Link href="/" className="primary">
        {t(locale, "backToHome")}
      </Link>
    </main>
  );
}
