import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import type { TuneStatus } from "@/lib/validation/schemas";

export function Visibility({
  status,
  onChange,
  disabled,
}: {
  status: TuneStatus;
  onChange: (next: TuneStatus) => void;
  disabled?: boolean;
}) {
  const locale = useLocale();
  return (
    <fieldset aria-disabled={disabled || undefined}>
      <legend>{t(locale, "fieldVisibility")}</legend>
      {(["draft", "published"] as const).map((value) => (
        <label key={value} className="radio">
          <input
            type="radio"
            name="vis"
            value={value}
            checked={value === status}
            aria-disabled={disabled || undefined}
            onClick={(event) => {
              if (disabled) event.preventDefault();
            }}
            onKeyDown={(event) => {
              if (event.repeat && event.key === "Enter") event.preventDefault();
              if (disabled && (event.key.startsWith("Arrow") || event.key === " "))
                event.preventDefault();
            }}
            onChange={() => {
              if (!disabled) onChange(value);
            }}
          />
          {t(locale, value === "draft" ? "visibilityDraftShort" : "visibilityPublic")}
          <small>{t(locale, value === "draft" ? "savePrivate" : "makePublic")}</small>
        </label>
      ))}
    </fieldset>
  );
}
