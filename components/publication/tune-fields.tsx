import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { preventRepeatEnter } from "@/components/ui/panel-activation";
import { useLocale } from "@/hooks/use-preferences";
import { t, type MessageKey } from "@/lib/i18n";
import { hasTuneEdits, hasUploadEdits } from "@/lib/publication";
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
  suspended?: boolean;
  saving?: boolean;
  error?: MessageKey;
  onEditedChange?: (edited: boolean) => void;
  onSubmit: (fields: TuneFieldsValue) => void;
}

export function TuneFields({
  initial,
  filename,
  children,
  ready = true,
  hidden,
  suspended,
  saving,
  error,
  onEditedChange,
  onSubmit,
}: Props) {
  const locale = useLocale();
  const titleField = useRef<HTMLInputElement>(null);
  const descriptionField = useRef<HTMLTextAreaElement>(null);
  const tagField = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const [title, setTitle] = useState(initial?.title);
  const [description, setDescription] = useState(initial?.description ?? "");
  const [tags, setTags] = useState<TagValue>({ selected: initial?.tags ?? [], draft: "" });
  const [activeTag, setActiveTag] = useState<number | null>(null);
  const [status, setStatus] = useState(initial?.status ?? "draft");
  const [invalid, setInvalid] = useState<"title" | "description" | null>(null);
  const suggestedTitle = limitTitle((filename ?? "").replace(/\.midi?$/i, ""));
  const name = title ?? suggestedTitle;
  const titleError =
    invalid === "title" &&
    !publishFields.shape.title.safeParse(name).success &&
    (name.trim() ? "checkTuneTitle" : "titleRequired");
  const message = invalid === "description" ? "checkTuneDescription" : error;
  const edited = initial
    ? hasTuneEdits(initial, { title: name, description, tags: tags.selected, status }, tags.draft)
    : hasUploadEdits(
        suggestedTitle,
        { title: name, description, tags: tags.selected, status },
        tags.draft,
      );
  useLayoutEffect(() => {
    onEditedChange?.(edited);
  }, [edited, onEditedChange]);
  useLayoutEffect(() => {
    if (suspended) composing.current = false;
  }, [suspended]);
  if (suspended) {
    if (activeTag !== null) setActiveTag(null);
    return null;
  }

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
    if (!checked.success) {
      const field = checked.error.issues[0].path[0];
      if (field !== "title" && field !== "description") {
        setTags({ selected: result.tags, draft: "", error: "checkTuneTags" });
        tagField.current?.focus();
        return;
      }
      setInvalid(field);
      const input = field === "title" ? titleField.current : descriptionField.current;
      input?.focus({ preventScroll: true });
      input?.scrollIntoView({ block: "center" });
      return;
    }
    setInvalid(null);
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
            <span id="titleLabel">{t(locale, "fieldTitle")}</span>
            <span className="fieldFrame">
              <input
                id="titleField"
                aria-labelledby="titleLabel"
                aria-invalid={titleError ? true : undefined}
                aria-describedby={titleError ? "titleError" : undefined}
                ref={titleField}
                required
                readOnly={saving}
                aria-disabled={saving || undefined}
                maxLength={MAX_TITLE_LENGTH}
                value={name}
                onKeyDown={preventRepeatEnter}
                onChange={(event) => {
                  setTitle(event.target.value);
                  if (titleError && event.target.value.trim()) setInvalid(null);
                }}
              />
            </span>
            {titleError && (
              <span id="titleError" role="alert">
                {t(locale, titleError)}
              </span>
            )}
          </label>
          <label>
            {t(locale, "fieldDescription")}
            <textarea
              id="desc"
              ref={descriptionField}
              aria-invalid={invalid === "description" ? true : undefined}
              aria-describedby={invalid === "description" ? "descriptionError" : undefined}
              rows={2}
              maxLength={MAX_DESCRIPTION_LENGTH}
              readOnly={saving}
              aria-disabled={saving || undefined}
              value={description}
              onChange={(event) => {
                setDescription(event.target.value);
                if (invalid === "description") setInvalid(null);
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
      {message && (
        <p role="alert" id={invalid === "description" ? "descriptionError" : undefined}>
          {t(locale, message)}
        </p>
      )}
      {ready && (
        <button
          type="submit"
          className="primary"
          aria-disabled={saving || undefined}
          aria-busy={saving || undefined}
          onKeyDown={preventRepeatEnter}
        >
          {t(locale, saving ? "saving" : initial ? "save" : "reviewButton")}
        </button>
      )}
    </form>
  );
}
