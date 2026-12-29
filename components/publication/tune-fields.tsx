import { useState, type ReactNode, type FormEvent } from "react";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { addTags } from "@/lib/tune-tags";
import {
  MAX_TITLE_LENGTH,
  MAX_DESCRIPTION_LENGTH,
  limitTitle,
  publishFields,
} from "@/lib/validation/schemas";
import { TagCombobox, type TagValue } from "./tag-combobox";
import { Visibility } from "./visibility";

export type TuneFieldsValue = ReturnType<typeof publishFields.parse>;
interface FieldsProps {
  initial?: TuneFieldsValue;
  filename?: string;
  locked?: boolean;
  hidden?: boolean;
  onSubmit: (fields: TuneFieldsValue) => void;
  children: ReactNode;
}
export function TuneFields({ initial, filename, locked, hidden, onSubmit, children }: FieldsProps) {
  const locale = useLocale();
  const [title, setTitle] = useState<string | null>(initial?.title ?? null);
  const [description, setDescription] = useState(initial?.description ?? "");
  const [status, setStatus] = useState(initial?.status ?? "draft");
  const [tags, setTags] = useState<TagValue>({ values: initial?.tags ?? [], draft: "" });
  const [invalid, setInvalid] = useState(false);
  const name = title ?? limitTitle((filename ?? "").replace(/\.(mid|midi)$/i, ""));

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked) return;
    const next = addTags(tags.values, tags.draft);
    if (next.error) {
      setTags({ ...tags, error: next.error });
      event.currentTarget.querySelector<HTMLInputElement>('[name="tagDraft"]')?.focus();
      return;
    }
    setTags({ values: next.tags, draft: "" });
    const input = publishFields.safeParse({ title: name, description, tags: next.tags, status });
    setInvalid(!input.success);
    if (input.success) onSubmit(input.data);
  }
  return (
    <form hidden={hidden} className="stack" onSubmit={submit}>
      <label>
        {t(locale, "fieldTitle")}
        <input
          required
          maxLength={MAX_TITLE_LENGTH}
          value={name}
          disabled={locked}
          onChange={(e) => {
            setTitle(e.target.value);
            setInvalid(false);
          }}
        />
      </label>
      <label>
        {t(locale, "fieldDescription")}
        <textarea
          rows={2}
          maxLength={MAX_DESCRIPTION_LENGTH}
          value={description}
          disabled={locked}
          onChange={(e) => {
            setDescription(e.target.value);
            setInvalid(false);
          }}
        />
      </label>
      <fieldset disabled={locked}>
        <TagCombobox value={tags} onChange={setTags} />
      </fieldset>
      <fieldset disabled={locked}>
        <Visibility value={status} onChange={setStatus} />
      </fieldset>
      {invalid && <p role="alert">{t(locale, "checkTuneTitle")}</p>}
      {children}
    </form>
  );
}
