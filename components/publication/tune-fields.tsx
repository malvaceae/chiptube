import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { useLocale } from "@/hooks/use-preferences";
import { t, type MessageKey } from "@/lib/i18n";
import { addTags } from "@/lib/tune-tags";
import {
  MAX_DESCRIPTION_LENGTH,
  MAX_TITLE_LENGTH,
  limitTitle,
  publishFields,
} from "@/lib/validation/schemas";
import { TagCombobox, type TagValue } from "./tag-combobox";
import { Visibility } from "./visibility";

export type TuneFieldsValue = ReturnType<typeof publishFields.parse>;

interface Props {
  initial?: TuneFieldsValue;
  filename?: string;
  children?: ReactNode;
  ready?: boolean;
  hidden?: boolean;
  saving?: boolean;
  error?: MessageKey;
  onSubmit: (fields: TuneFieldsValue) => void;
}

export function TuneFields({
  initial,
  filename,
  children,
  ready = true,
  hidden,
  saving,
  error,
  onSubmit,
}: Props) {
  const locale = useLocale();
  const titleField = useRef<HTMLInputElement>(null);
  const tagField = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const [title, setTitle] = useState(initial?.title);
  const [description, setDescription] = useState(initial?.description ?? "");
  const [tags, setTags] = useState<TagValue>({ selected: initial?.tags ?? [], draft: "" });
  const [activeTag, setActiveTag] = useState<number | null>(null);
  const [status, setStatus] = useState(initial?.status ?? "draft");
  const [invalid, setInvalid] = useState(false);
  const name = title ?? limitTitle((filename ?? "").replace(/\.midi?$/i, ""));
  const message = invalid ? (name.trim() ? "checkTuneTitle" : "titleRequired") : error;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || saving || hidden || composing.current) return;
    const result = addTags(tags.selected, tags.draft);
    if (result.error) {
      setTags({ ...tags, error: result.error });
      tagField.current?.focus();
      setActiveTag(null);
      return;
    }
    setActiveTag(null);
    setTags({ selected: result.tags, draft: "" });
    const checked = publishFields.safeParse({
      title: name,
      description,
      tags: result.tags,
      status,
    });
    setInvalid(!checked.success);
    if (!checked.success) {
      titleField.current?.focus();
      return;
    }
    onSubmit(checked.data);
  }

  return (
    <form
      className="stack"
      noValidate
      hidden={hidden}
      onSubmit={submit}
      onCompositionStart={() => {
        composing.current = true;
      }}
      onCompositionEnd={() => {
        composing.current = false;
      }}
    >
      {children}
      {ready && (
        <>
          <label>
            {t(locale, "fieldTitle")}
            <input
              id="titleField"
              ref={titleField}
              required
              disabled={saving}
              maxLength={MAX_TITLE_LENGTH}
              value={name}
              onChange={(event) => {
                setTitle(event.target.value);
                setInvalid(false);
              }}
            />
          </label>
          <label>
            {t(locale, "fieldDescription")}
            <textarea
              id="desc"
              rows={2}
              maxLength={MAX_DESCRIPTION_LENGTH}
              disabled={saving}
              value={description}
              onChange={(event) => {
                setDescription(event.target.value);
                setInvalid(false);
              }}
            />
          </label>
          <TagCombobox
            field={tagField}
            value={tags}
            onChange={setTags}
            active={activeTag}
            setActive={setActiveTag}
            disabled={saving}
          />
          <Visibility status={status} onChange={setStatus} disabled={saving} />
        </>
      )}
      {message && <p role="alert">{t(locale, message)}</p>}
      {ready && (
        <button type="submit" className="primary" disabled={saving}>
          {t(locale, saving ? "saving" : initial ? "save" : "reviewButton")}
        </button>
      )}
    </form>
  );
}
