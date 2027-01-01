import { useCallback, type RefObject } from "react";
import { preventRepeatEnter } from "@/components/ui/panel-activation";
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
  const actionButton = useCallback(
    (button: HTMLButtonElement | null) => {
      if (!button) return;
      return () => {
        // 取得完了でボタンが消えるときにフォーカスがbodyへ落ちないようにする。
        if (document.activeElement === button) {
          if (retryHeading?.current) retryHeading.current.focus();
          else document.getElementById("body")?.focus({ preventScroll: true });
        }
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
        ref={actionButton}
        type="button"
        className="minor"
        onKeyDown={preventRepeatEnter}
        onClick={loading ? undefined : more}
        aria-disabled={loading || undefined}
        aria-busy={loading || undefined}
      >
        {t(locale, loading ? "loading" : failed ? "tryAgain" : "loadMore")}
      </button>
    </div>
  );
}
