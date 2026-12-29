import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import type { TuneStatus } from "@/lib/validation/schemas";

export function Visibility({
  value,
  onChange,
}: {
  value: TuneStatus;
  onChange: (next: TuneStatus) => void;
}) {
  const locale = useLocale();
  return (
    <fieldset>
      <legend>{t(locale, "fieldVisibility")}</legend>
      {(["draft", "published"] as const).map((mode) => (
        <label className="radio" key={mode}>
          <input
            name="vis"
            type="radio"
            value={mode}
            checked={mode === value}
            onChange={() => onChange(mode)}
          />
          {t(locale, mode === "draft" ? "visibilityDraftShort" : "visibilityPublic")}
          <small>{t(locale, mode === "draft" ? "savePrivate" : "makePublic")}</small>
        </label>
      ))}
    </fieldset>
  );
}
