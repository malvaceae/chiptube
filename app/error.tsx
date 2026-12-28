"use client";

import { useLocale } from "@/components/shell/preferences";
import { t } from "@/lib/i18n";

export default function ErrorPage({ retry }: { retry: () => void }) {
  const locale = useLocale();
  return (
    <div className="mx-auto max-w-lg py-12 text-center">
      <h1 role="alert" className="mb-4 text-lg font-semibold text-danger">
        {t(locale, "errorHeading")}
      </h1>
      <button type="button" onClick={retry} className="button button-primary">
        {t(locale, "tryAgain")}
      </button>
    </div>
  );
}
