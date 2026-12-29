import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";

interface PageControlsProps {
  available: boolean;
  loading: boolean;
  failed: boolean;
  more: () => Promise<void>;
}

export function PageControls({ available, loading, failed, more }: PageControlsProps) {
  const locale = useLocale();
  if (!available && !failed && !loading) return null;
  return (
    <div className="line pageControls">
      {failed && <p role="alert">{t(locale, "errorHeading")}</p>}
      <button type="button" className="minor" onClick={more} disabled={loading}>
        {t(locale, loading ? "loading" : failed ? "tryAgain" : "loadMore")}
      </button>
    </div>
  );
}
