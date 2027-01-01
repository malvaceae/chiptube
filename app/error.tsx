"use client";
import { useEffect, useRef, useTransition } from "react";
import { PageCopy } from "@/components/shell/page-copy";
import { preventRepeatEnter } from "@/components/ui/panel-activation";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";

export default function ErrorPage({ retry }: { retry: () => void }) {
  const locale = useLocale();
  const [pending, startRetry] = useTransition();
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // 再取得も失敗するとエラー画面ごと作り直され、元のボタンはフォーカスを失う。
    if (document.activeElement === document.body) button.current?.focus();
  }, []);
  return (
    <main id="body" className="frame empty" tabIndex={-1}>
      <PageCopy page="error" />
      <h1 role="alert">{t(locale, "errorHeading")}</h1>
      <button
        ref={button}
        type="button"
        className="primary retry"
        aria-disabled={pending}
        aria-busy={pending}
        onKeyDown={preventRepeatEnter}
        onClick={() => {
          if (!pending) startRetry(retry);
        }}
      >
        {t(locale, pending ? "loading" : "tryAgain")}
      </button>
    </main>
  );
}
