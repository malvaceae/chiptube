import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { tunes } from "cdk-blocks";
import { Icon } from "@/components/ui/icon";
import { useLocale } from "@/hooks/use-preferences";
import { t, type MessageKey } from "@/lib/i18n";
import { addTags, tagName } from "@/lib/tune-tags";
import {
  MAX_TAGS_PER_TUNE as limit,
  normalizeTagSlug as key,
  tagInputSchema,
} from "@/lib/validation/schemas";
export interface TagValue {
  values: string[];
  draft: string;
  error?: MessageKey;
}

export function TagCombobox({
  value,
  onChange,
}: {
  value: TagValue;
  onChange: (next: TagValue) => void;
}) {
  const { values, draft, error } = value;
  const locale = useLocale(),
    id = useId();
  const field = useRef<HTMLInputElement>(null),
    list = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const [opened, setOpened] = useState(false);
  const [active, setActive] = useState(-1);
  const [popular, setPopular] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void tunes.listPopularTags(12).then(
      (tags) => {
        if (live) setPopular(tags.map((x) => x.name));
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, []);
  const raw = tagName(draft),
    search = key(raw);
  const selected = (name: string) => values.findIndex((value) => key(value) === key(name));
  const options = [
    ...popular,
    ...values.filter((item) => !popular.some((v) => key(item) === key(v))),
  ]
    .filter((t) => key(t).includes(search))
    .map((name) => ({ name, add: false }));
  if (raw && tagInputSchema.safeParse(raw).success && !options.some((o) => key(o.name) === search))
    options.unshift({ name: raw, add: true });
  const open = opened && !error;
  function expand(show: boolean) {
    setOpened(show);
    setActive(-1);
  }
  useLayoutEffect(() => {
    const el = list.current;
    if (!open || !el) return;
    const anchor = el.parentElement!;
    function locate() {
      if (!el) return;
      const rect = anchor.getBoundingClientRect(),
        modal = anchor.closest("dialog");
      const below = (modal?.getBoundingClientRect().bottom ?? innerHeight) - rect.bottom - 10;
      const above =
        rect.top -
        (modal?.querySelector(".dialogHead")?.getBoundingClientRect().bottom ??
          document.querySelector(".top")?.getBoundingClientRect().bottom ??
          0) -
        10;
      const up = below < 165 && above > below;
      el.classList.toggle("above", up);
      el.style.maxHeight = Math.max(62, Math.min(195, up ? above : below)) + "px";
    }
    locate();
    const observer = new ResizeObserver(locate);
    observer.observe(anchor);
    window.addEventListener("resize", locate);
    window.addEventListener("scroll", locate, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", locate);
      window.removeEventListener("scroll", locate, true);
    };
  }, [open]);
  useLayoutEffect(() => {
    if (active >= 0) list.current?.children[active]?.scrollIntoView({ block: "nearest" });
    else if (list.current) list.current.scrollTop = 0;
  }, [active, open, draft]);
  function commit(input: string, suggestion = false) {
    const result = addTags(values, suggestion ? [input] : input);
    if (result.error) {
      onChange({ values, draft: input, error: result.error });
      expand(false);
      return;
    }
    onChange({ values: result.tags, draft: "" });
    expand(true);
  }
  function remove(i: number) {
    onChange({ values: values.filter((_, n) => i !== n), draft });
    field.current?.focus({ preventScroll: true });
    expand(true);
  }
  function choose(i: number) {
    const option = options[i];
    if (!option) return;
    const n = selected(option.name);
    if (n < 0) commit(option.add ? draft : option.name, !option.add);
    else {
      onChange({ values: values.filter((_, i) => n !== i), draft: "" });
      expand(true);
    }
    field.current?.focus({ preventScroll: true });
  }
  function input(text: string) {
    if (!composing.current && /[,、]/.test(text)) commit(text);
    else {
      onChange({ values, draft: text });
      expand(true);
    }
  }
  return (
    <div
      className="tagEditor"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) expand(false);
      }}
    >
      <div className="line">
        <label className="grow" htmlFor={id}>
          {t(locale, "fieldTags")}
        </label>
        <small id={id + "-count"} className="tagCount">
          {values.length} / {limit}
        </small>
      </div>
      <div className="tagAnchor">
        <div className="tagBox">
          <div className="tagEntry">
            <span className="tokens">
              {values.map((tag, i) => (
                <button
                  key={key(tag)}
                  type="button"
                  className="token"
                  aria-label={t(locale, "tagRemove") + " #" + tag}
                  onClick={() => remove(i)}
                >
                  <span>#{tag}</span>
                  <Icon name="close" size={14} />
                </button>
              ))}
            </span>
            <input
              id={id}
              className="tagField"
              ref={field}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={open}
              aria-controls={id + "-choices"}
              aria-activedescendant={open && active >= 0 ? id + "-" + active : undefined}
              aria-describedby={id + "-hint " + id + "-count " + id + "-notice"}
              aria-invalid={!!error}
              autoComplete="off"
              enterKeyHint="done"
              type="text"
              value={draft}
              name="tagDraft"
              placeholder={t(
                locale,
                values.length === limit
                  ? "tagLimitReached"
                  : values.length
                    ? "tagAdd"
                    : "fieldTagsPlaceholder",
              )}
              onChange={(e) => input(e.target.value)}
              onCompositionStart={() => {
                composing.current = true;
              }}
              onCompositionEnd={(e) => {
                composing.current = false;
                input(e.currentTarget.value);
              }}
              onFocus={() => expand(true)}
              onKeyDown={(e) => {
                if (
                  composing.current ||
                  e.nativeEvent.isComposing ||
                  e.nativeEvent.keyCode === 229 ||
                  e.metaKey ||
                  e.ctrlKey ||
                  e.altKey
                )
                  return;
                if (e.key === "Escape" && open) {
                  e.preventDefault();
                  e.stopPropagation();
                  expand(false);
                }
                if (e.key === "Tab") expand(false);
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  setOpened(true);
                  if (options.length)
                    setActive(
                      e.key === "ArrowDown"
                        ? (active + 1) % options.length
                        : active < 1
                          ? options.length - 1
                          : active - 1,
                    );
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  if (open && active >= 0) choose(active);
                  else if (draft.trim()) commit(draft);
                  else expand(!open);
                } else if (e.key === "Backspace" && !draft && values.length && !e.repeat) {
                  e.preventDefault();
                  remove(values.length - 1);
                }
              }}
            />
          </div>
          <button
            type="button"
            className="ib tagToggle"
            aria-label={t(locale, open ? "tagClose" : "tagOpen")}
            aria-controls={id + "-choices"}
            aria-expanded={open}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              field.current?.focus({ preventScroll: true });
              expand(!open);
            }}
          >
            <Icon name="down" size={17} />
          </button>
        </div>
        <div
          ref={list}
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- 入力にフォーカスを保ったまま新規候補と複数選択を併用する。
          role="listbox"
          id={id + "-choices"}
          className="tagChoices"
          aria-label={t(locale, "tagChoices")}
          aria-multiselectable="true"
          hidden={!open}
        >
          {options.map(({ name, add }, i) => {
            const checked = selected(name) >= 0;
            return (
              <button
                type="button"
                tabIndex={-1}
                key={key(name)}
                // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- 入力欄のaria-activedescendantから選択状態を参照する。
                role="option"
                className={active === i ? "current" : undefined}
                id={id + "-" + i}
                aria-selected={checked}
                aria-disabled={!checked && values.length === limit}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(i)}
              >
                {add ? <Icon name="plus" size={16} /> : <i>#</i>}
                <span>{name}</span>
                {checked && <Icon name="check" size={17} />}
              </button>
            );
          })}
          {failed ? (
            <div className="tagEmpty">{t(locale, "tagUnavailable")}</div>
          ) : (
            !options.length && <div className="tagEmpty">{t(locale, "tagEmpty")}</div>
          )}
        </div>
      </div>
      <small id={id + "-hint"} className="tagHint">
        {t(locale, "tagHint")}
      </small>
      <output id={id + "-notice"} className="tagNotice">
        {error ? t(locale, error) : ""}
      </output>
    </div>
  );
}
