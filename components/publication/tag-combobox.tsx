import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type KeyboardEvent,
  type RefObject,
  type SetStateAction,
} from "react";
import { tunes } from "cdk-blocks";
import { Icon } from "@/components/ui/icon";
import { useLocale } from "@/hooks/use-preferences";
import { t, type MessageKey } from "@/lib/i18n";
import { addTags, tagListPlacement, tagName } from "@/lib/tune-tags";
import { MAX_TAGS_PER_TUNE, normalizeTagSlug, tagInputSchema } from "@/lib/validation/schemas";

export interface TagValue {
  selected: string[];
  draft: string;
  error?: MessageKey;
}

interface Props {
  field: RefObject<HTMLInputElement | null>;
  value: TagValue;
  onChange: (next: TagValue) => void;
  active: number | null;
  setActive: Dispatch<SetStateAction<number | null>>;
  disabled?: boolean;
}

export function TagCombobox({ field, value, onChange, active, setActive, disabled }: Props) {
  const locale = useLocale();
  const { selected, draft, error } = value;
  const [popular, setPopular] = useState<string[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const anchorSize = useRef<HTMLSpanElement>(null);
  const dialogSize = useRef<HTMLSpanElement>(null);
  const composing = useRef(false);
  const full = selected.length === MAX_TAGS_PER_TUNE;
  // 未選択のまま開いているときは-1、閉じているときはnull。
  const open = active !== null && !disabled;
  const name = tagName(draft);
  const key = normalizeTagSlug(name);
  const pool = new Map(popular.map((tag) => [normalizeTagSlug(tag), tag]));
  for (const tag of selected) {
    const slug = normalizeTagSlug(tag);
    if (!pool.has(slug)) pool.set(slug, tag);
  }
  const options = [...pool]
    .filter(([slug]) => slug.includes(key))
    .map(([slug, tag]) => ({ slug, tag, add: false }));
  if (!pool.has(key) && tagInputSchema.safeParse(name).success)
    options.unshift({ slug: key, tag: name, add: true });

  useEffect(() => {
    let live = true;
    void tunes.listPopularTags(12).then(
      (tags) => {
        if (live) {
          setPopular(tags.map((tag) => tag.name));
          setActive((current) => (current === null ? null : -1));
        }
      },
      () => {
        if (live) setUnavailable(true);
      },
    );
    return () => {
      live = false;
    };
  }, [setActive]);

  useLayoutEffect(() => {
    const container = row.current;
    const box = list.current?.parentElement;
    if (!container || !box) return;
    // Flexの行数はCSSで参照できないため、折り返し時だけ枠に余白を足す。
    const syncWrapped = () => {
      const firstToken = container.querySelector(".token");
      const input = field.current;
      if (!firstToken || !input) {
        delete box.dataset.wrapped;
        return;
      }
      const firstBottom = firstToken.getBoundingClientRect().bottom;
      const lastToken = container.querySelector("#tokens")?.lastElementChild;
      const wrapped =
        firstBottom - 1 <= input.getBoundingClientRect().top ||
        (lastToken instanceof HTMLElement &&
          firstBottom - 1 <= lastToken.getBoundingClientRect().top);
      box.toggleAttribute("data-wrapped", wrapped);
    };
    syncWrapped();
    const observer = new ResizeObserver(syncWrapped);
    observer.observe(container);
    return () => observer.disconnect();
  }, [selected, draft, field, locale]);

  useLayoutEffect(() => {
    const choices = list.current;
    const anchor = choices?.parentElement;
    const dialog = anchor?.closest("dialog");
    const anchorProbe = anchorSize.current;
    const dialogProbe = dialogSize.current;
    if (!open || !choices || !anchor || !dialog || !anchorProbe || !dialogProbe) return;
    const head = dialog.querySelector(".dialogHead");
    const submit = field.current?.form?.querySelector('button[type="submit"]');
    const viewport = window.visualViewport;
    const locate = () => {
      const box = anchor.getBoundingClientRect();
      const bounds = dialog.getBoundingClientRect();
      const top = viewport?.offsetTop ?? 0;
      const bottom = top + (viewport?.height ?? window.innerHeight);
      const { up, available } = tagListPlacement(
        box.top - Math.max(top, head?.getBoundingClientRect().bottom ?? bounds.top),
        Math.min(bounds.bottom, bottom) - box.bottom,
        (submit?.getBoundingClientRect().top ?? bounds.bottom) - box.bottom,
      );
      choices.classList.toggle("above", up);
      choices.style.setProperty("--tag-popup-space", available + "px");
    };
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Element && !event.target.closest(".tagEditor")) setActive(null);
    };
    const keepFocus = (event: MouseEvent) => {
      event.preventDefault();
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || composing.current || event.isComposing || event.keyCode === 229)
        return;
      event.preventDefault();
      event.stopPropagation();
      field.current?.focus({ preventScroll: true });
      setActive(null);
    };
    const observer = new ResizeObserver(locate);
    // 折り返しで祖先の高さが変わっても、行より深い要素なら同じ描画前に再計測できる。
    observer.observe(anchorProbe);
    observer.observe(dialogProbe);
    locate();
    dialog.addEventListener("pointerdown", outside);
    dialog.addEventListener("keydown", escape);
    dialog.addEventListener("scroll", locate, { passive: true });
    choices.addEventListener("mousedown", keepFocus);
    window.addEventListener("resize", locate);
    viewport?.addEventListener("resize", locate);
    viewport?.addEventListener("scroll", locate);
    return () => {
      observer.disconnect();
      dialog.removeEventListener("pointerdown", outside);
      dialog.removeEventListener("keydown", escape);
      dialog.removeEventListener("scroll", locate);
      choices.removeEventListener("mousedown", keepFocus);
      window.removeEventListener("resize", locate);
      viewport?.removeEventListener("resize", locate);
      viewport?.removeEventListener("scroll", locate);
    };
  }, [open, field, setActive]);

  useLayoutEffect(() => {
    if (open && active >= 0) {
      list.current?.querySelector("#pickTag" + active)?.scrollIntoView({ block: "nearest" });
    } else if (list.current) {
      list.current.scrollTop = 0;
    }
  }, [active, open, draft, selected, popular]);

  function expand(show: boolean) {
    setActive(show ? -1 : null);
  }

  function commit(raw: string | string[]) {
    const result = addTags(selected, raw);
    if (result.error) {
      onChange({ selected, draft: typeof raw === "string" ? raw : draft, error: result.error });
      expand(false);
      return;
    }
    onChange({ selected: result.tags, draft: "" });
    expand(true);
  }

  function remove(index: number, keepDraft = true) {
    onChange({ selected: selected.filter((_, i) => i !== index), draft: keepDraft ? draft : "" });
    field.current?.focus({ preventScroll: true });
    expand(true);
  }
  function indexOf(slug: string) {
    return selected.findIndex((tag) => normalizeTagSlug(tag) === slug);
  }
  function choose(index: number) {
    const item = options[index];
    if (!item) return;
    const previous = indexOf(item.slug);
    if (previous >= 0) return remove(previous, false);
    if (full) {
      onChange({ selected, draft, error: "tagChoiceLimit" });
      expand(false);
      return;
    }
    field.current?.focus({ preventScroll: true });
    commit([item.tag]);
  }

  function input(raw: string) {
    if (/[,、]/.test(raw)) return commit(raw);
    onChange({ selected, draft: raw });
    expand(true);
  }

  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Tab") return expand(false);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const n = options.length;
      const index = active ?? -1;
      if (!n) expand(true);
      else setActive(event.key === "ArrowDown" ? (index + 1) % n : index < 1 ? n - 1 : index - 1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (open && active >= 0) choose(active);
      else if (draft.trim()) commit(draft);
      else expand(!open);
    } else if (event.key === "Backspace" && !draft && selected.length && !event.repeat) {
      event.preventDefault();
      remove(selected.length - 1);
    }
  }

  return (
    <div
      className="tagEditor"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) expand(false);
      }}
    >
      <div className="line">
        <label id="tagLabel" className="grow" htmlFor="tagField">
          {t(locale, "fieldTags")}
        </label>
        <small id="tagCount">
          {selected.length} / {MAX_TAGS_PER_TUNE}
        </small>
      </div>
      <div className="tagAnchor tagBox">
        <div className="tagRow" ref={row}>
          {open && <span ref={anchorSize} className="tagSizeProbe" aria-hidden="true" />}
          <div className="tagEntry">
            <span id="tokens">
              {selected.map((tag, i) => (
                <button
                  type="button"
                  className="token"
                  disabled={disabled}
                  key={tag}
                  aria-label={
                    locale === "ja"
                      ? "#" + tag + t(locale, "tagRemove")
                      : t(locale, "tagRemove") + " #" + tag
                  }
                  onClick={() => remove(i)}
                >
                  <span>#{tag}</span>
                  <Icon name="close" size={14} />
                </button>
              ))}
            </span>
            {/* 入力欄を包むとタップ補正の候補から外れるため、直前の兄弟として空き領域を受ける。 */}
            {/* oxlint-disable-next-line jsx-a11y/label-has-associated-control -- 見出しと別に欄内余白のタップを入力へ渡す空ラベル。 */}
            <label className="tagInput" htmlFor="tagField" />
            <input
              ref={field}
              id="tagField"
              role="combobox"
              aria-autocomplete="list"
              aria-controls="tagChoices"
              aria-expanded={open}
              aria-labelledby="tagLabel"
              aria-describedby="tagHint tagCount tagNotice"
              aria-invalid={error ? true : undefined}
              aria-activedescendant={
                open && active >= 0 && options[active] ? "pickTag" + active : undefined
              }
              autoComplete="off"
              enterKeyHint="done"
              type="text"
              disabled={disabled}
              placeholder={
                full ? undefined : t(locale, selected.length ? "tagAdd" : "fieldTagsPlaceholder")
              }
              value={draft}
              onFocus={() => expand(true)}
              onClick={() => expand(true)}
              onKeyDown={keyDown}
              onCompositionStart={() => {
                composing.current = true;
              }}
              onCompositionEnd={(event) => {
                composing.current = false;
                input(event.currentTarget.value);
              }}
              onChange={(event) => {
                if (composing.current) onChange({ selected, draft: event.target.value });
                else input(event.target.value);
              }}
            />
          </div>
          <button
            type="button"
            className="ib tagToggle"
            disabled={disabled}
            aria-label={t(locale, open ? "tagClose" : "tagOpen")}
            aria-controls="tagChoices"
            aria-expanded={open}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              field.current?.focus({ preventScroll: true });
              expand(!open);
            }}
          >
            <Icon name="down" size={17} />
          </button>
        </div>
        <div ref={list} tabIndex={-1} className="tagPopup" hidden={!open}>
          <div
            tabIndex={-1}
            // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- 編集欄にフォーカスを置きながら複数選択と新規入力を扱う。
            role="listbox"
            id="tagChoices"
            aria-label={t(locale, "tagChoices")}
            aria-multiselectable="true"
          >
            {options.map(({ tag, slug, add }, i) => {
              const chosen = indexOf(slug) >= 0;
              return (
                <div
                  tabIndex={-1}
                  // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- 選択状態と新規追加を区別するリストボックス内の候補。
                  role="option"
                  id={"pickTag" + i}
                  key={slug}
                  aria-selected={chosen}
                  aria-disabled={full && !chosen}
                  className={active === i ? "current" : undefined}
                  onClick={() => choose(i)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      choose(i);
                    }
                  }}
                >
                  {add ? <Icon name="plus" size={16} /> : <i>#</i>}
                  <span>
                    {tag}
                    {add && t(locale, "addTagSuffix")}
                  </span>
                  {chosen && <Icon name="check" size={17} />}
                </div>
              );
            })}
          </div>
          {!options.length && <output className="tagEmpty">{t(locale, "tagEmpty")}</output>}
        </div>
      </div>
      <small>
        <label id="tagHint" htmlFor="tagField">
          {t(locale, "tagHint")}
          {open && <span ref={dialogSize} className="tagSizeProbe" aria-hidden="true" />}
        </label>
      </small>
      <output id="tagNotice">
        {error ? t(locale, error) : unavailable ? t(locale, "tagUnavailable") : ""}
      </output>
    </div>
  );
}
