import { useId } from "react";
import type { TuneListItem } from "cdk-blocks";
import { useLocale } from "@/components/shell/preferences";
import { t } from "@/lib/i18n";
import {
  MAX_TITLE_LENGTH,
  MAX_DESCRIPTION_LENGTH,
  MAX_TAGS_PER_TUNE,
  splitTags,
  tagInputSchema,
  type TuneStatus,
} from "@/lib/validation/schemas";

export interface TuneFormValue {
  title: string;
  description: string;
  tagsInput: string;
  status: TuneStatus;
}

export function initialTuneFields(tune: TuneListItem): TuneFormValue {
  return {
    title: tune.title,
    description: tune.description,
    tagsInput: tune.tags.map((tag) => tag.name).join(", "),
    status: tune.status,
  };
}

export function tuneInput({ title, description, tagsInput, status }: TuneFormValue) {
  return { title, description, tags: splitTags(tagsInput), status };
}

export function TuneFields({
  value,
  onChange,
  onTitleBlur,
  disabled,
}: {
  value: TuneFormValue;
  onChange: (next: TuneFormValue) => void;
  onTitleBlur?: () => void;
  disabled: boolean;
}) {
  const locale = useLocale();
  const id = useId();
  const tags = splitTags(value.tagsInput);
  const invalid =
    tags.length > MAX_TAGS_PER_TUNE || tags.some((tag) => !tagInputSchema.safeParse(tag).success);
  return (
    <fieldset className="grid min-w-0 gap-4" disabled={disabled}>
      <label className="grid gap-1 font-medium" htmlFor={id + "-title"}>
        {t(locale, "fieldTitle")}
        <input
          id={id + "-title"}
          className="field"
          type="text"
          required
          maxLength={MAX_TITLE_LENGTH}
          value={value.title}
          placeholder={t(locale, "fieldTitlePlaceholder")}
          onChange={(e) => onChange({ ...value, title: e.currentTarget.value })}
          onBlur={onTitleBlur}
        />
      </label>
      <label className="grid gap-1 font-medium" htmlFor={id + "-description"}>
        {t(locale, "fieldDescription")}
        <textarea
          id={id + "-description"}
          className="field"
          rows={3}
          maxLength={MAX_DESCRIPTION_LENGTH}
          value={value.description}
          placeholder={t(locale, "fieldDescriptionPlaceholder")}
          onChange={(e) => onChange({ ...value, description: e.currentTarget.value })}
        />
      </label>
      <div className="grid gap-1">
        <label className="font-medium" htmlFor={id + "-tags"}>
          {t(locale, "fieldTags")} ({tags.length}/{MAX_TAGS_PER_TUNE})
        </label>
        <input
          id={id + "-tags"}
          className="field"
          type="text"
          value={value.tagsInput}
          ref={(input) => {
            input?.setCustomValidity(invalid ? t(locale, "checkTuneTags") : "");
          }}
          aria-invalid={invalid}
          aria-describedby={invalid ? id + "-error" : undefined}
          placeholder={t(locale, "fieldTagsPlaceholder")}
          onChange={(e) => onChange({ ...value, tagsInput: e.currentTarget.value })}
        />
        {invalid && (
          <p className="text-sm text-danger" id={id + "-error"}>
            {t(locale, "checkTuneTags")}
          </p>
        )}
      </div>
      <label className="grid gap-1 font-medium" htmlFor={id + "-status"}>
        {t(locale, "fieldVisibility")}
        <select
          id={id + "-status"}
          className="field"
          value={value.status}
          onChange={(e) =>
            onChange({
              ...value,
              status: e.currentTarget.value === "draft" ? "draft" : "published",
            })
          }
        >
          <option value="published">{t(locale, "visibilityPublic")}</option>
          <option value="draft">{t(locale, "visibilityDraft")}</option>
        </select>
      </label>
    </fieldset>
  );
}
