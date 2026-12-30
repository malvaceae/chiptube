import { useCallback, type RefObject } from "react";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";

interface PageControlsProps {
  available: boolean;
  loading: boolean;
  failed: boolean;
  more: () => Promise<void>;
  retryHeading?: RefObject<HTMLHeadingElement | null>;
}

export function PageControls({
  available,
  loading,
  failed,
  more,
  retryHeading,
}: PageControlsProps) {
  const locale = useLocale();
  const retryButton = useCallback(
    (button: HTMLButtonElement | null) => {
      if (!button) return;
      return () => {
        // 初回取得に成功すると再試行ボタンは消えるか、追加読み込みに変わる。
        if (document.activeElement === button)
          retryHeading?.current?.focus({ preventScroll: true });
      };
    },
    [retryHeading],
  );
  if (!available && !failed && !loading) return null;
  return (
    <div className="line pageControls">
      {failed && !loading && <p role="alert">{t(locale, "errorHeading")}</p>}
      <button
        key={retryHeading ? "retry" : "more"}
        ref={retryHeading ? retryButton : undefined}
        type="button"
        className="minor"
        onClick={loading ? undefined : more}
        disabled={loading && !retryHeading}
        aria-disabled={loading && retryHeading ? true : undefined}
      >
        {t(locale, loading ? "loading" : failed ? "tryAgain" : "loadMore")}
      </button>
    </div>
  );
}
