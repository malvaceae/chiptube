"use client";

import { useLocale } from "@/components/use-preferences";
import { t } from "@/lib/i18n";

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const locale = useLocale();

  return (
    <div className="mx-auto max-w-lg rounded-panel border border-border bg-surface p-6">
      <div className="flex items-center gap-2">
        <span className="size-2 rounded-full bg-danger" aria-hidden="true" />
        <p className="font-accent text-xs tracking-wider text-danger">ERROR</p>
      </div>
      <h2 className="mt-3 text-base font-semibold text-text">{t(locale, "errorHeading")}</h2>
      <p className="mt-2 font-mono text-xs break-all text-text-muted">{error.message}</p>
      <button
        type="button"
        onClick={reset}
        className="mt-5 inline-flex cursor-pointer items-center rounded-control bg-accent px-4 py-2 text-sm font-medium text-accent-foreground transition-opacity hover:opacity-90"
      >
        {t(locale, "tryAgain")}
      </button>
    </div>
  );
}
