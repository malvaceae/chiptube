"use client";

import Link from "next/link";
import { useLocale } from "@/components/shell/preferences";
import { t } from "@/lib/i18n";

export default function NotFound() {
  const locale = useLocale();
  return (
    <div className="py-12 text-center">
      <p className="font-mono text-sm text-text-muted">404</p>
      <h1 className="mt-2 mb-4 text-lg font-semibold">{t(locale, "pageMissing")}</h1>
      <Link href="/" className="button">
        {t(locale, "backToHome")}
      </Link>
    </div>
  );
}
