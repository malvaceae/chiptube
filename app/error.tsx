"use client";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";

export default function ErrorPage({ retry }: { retry: () => void }) {
  const locale = useLocale();
  return (
    <main id="body" className="frame empty" tabIndex={-1}>
      <h1 role="alert">{t(locale, "errorHeading")}</h1>
      <button type="button" className="primary" onClick={retry}>
        {t(locale, "tryAgain")}
      </button>
    </main>
  );
}
