import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";

export function PageControls({
  available,
  loading,
  failed,
  more,
}: {
  available: boolean;
  loading: boolean;
  failed: boolean;
  more: () => Promise<void>;
}) {
  const locale = useLocale();
  if (!failed && !available && !loading) return null;
  return (
    <div className="actions pageControls">
      {failed && <p role="alert">{t(locale, "errorHeading")}</p>}
      <button type="button" className="minor" onClick={() => void more()} disabled={loading}>
        {t(locale, loading ? "loading" : failed ? "tryAgain" : "loadMore")}
      </button>
    </div>
  );
}
