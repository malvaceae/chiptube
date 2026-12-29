import { useEffect, useEffectEvent, useId, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Icon } from "@/components/ui/icon";
import { t } from "@/lib/i18n";
import { feedHref, parseTuneSearch } from "@/lib/tune-search";
import type { TuneSort } from "@/lib/validation/schemas";
import { useLocale } from "./preferences";

export function HeaderSearch() {
  const home = usePathname() === "/";
  const params = useSearchParams();
  const query = home ? (params.get("q") ?? "") : "";
  const sort = home ? params.get("sort") : null;
  return (
    <SearchField
      key={query}
      query={query}
      tags={home ? params.getAll("tag") : []}
      sort={sort === "popular" || sort === "latest" ? sort : undefined}
    />
  );
}

function SearchField({ query, tags, sort }: { query: string; tags: string[]; sort?: TuneSort }) {
  const router = useRouter();
  const errorId = useId();
  const locale = useLocale();
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const composing = useRef(false);
  const [draft, setDraft] = useState(query);
  const [invalid, setInvalid] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    input.current?.setCustomValidity(invalid ? t(locale, "invalidSearch") : "");
  }, [invalid, locale]);

  const show = (from: HTMLElement) => {
    origin.current = from;
    flushSync(() => setExpanded(true));
    input.current?.focus();
    input.current?.select();
  };

  const reset = () => {
    origin.current = null;
    setInvalid(false);
    setDraft(query);
    setExpanded(false);
  };
  const close = () => {
    const previous = origin.current;
    flushSync(reset);
    if (previous?.isConnected && previous !== document.body && previous.offsetWidth)
      previous.focus();
    else if (trigger.current?.offsetWidth) trigger.current.focus();
    else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  };

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const target = event.target;
    if (
      !(target instanceof HTMLElement) ||
      event.isComposing ||
      composing.current ||
      event.defaultPrevented ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey
    )
      return;

    if (event.key === "Escape" && input.current?.form?.contains(target)) {
      event.preventDefault();
      close();
    } else if (
      event.key === "/" &&
      !target.isContentEditable &&
      !target.closest("input,textarea,select,dialog,[popover],[role=textbox],[role=combobox]")
    ) {
      event.preventDefault();
      if (!event.repeat) show(target);
    }
  });
  useEffect(() => {
    const onFocus = (event: FocusEvent) => {
      const form = input.current?.form;
      if (!form || !(event.target instanceof Node)) return;
      if (form.contains(event.target)) {
        if (event.relatedTarget instanceof HTMLElement && !form.contains(event.relatedTarget)) {
          origin.current ??= event.relatedTarget;
        }
        setExpanded(true);
      } else {
        origin.current = null;
        setExpanded(false);
      }
    };
    document.addEventListener("focusin", onFocus);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("focusin", onFocus);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (composing.current) return;
    const search = parseTuneSearch(draft, tags);
    if (!search) {
      setInvalid(true);
      input.current?.focus();
      return;
    }
    reset();
    input.current?.blur();
    router.push(feedHref({ ...search, sort }));
  };

  return (
    <search className="header-search" data-expanded={expanded}>
      <button
        ref={trigger}
        type="button"
        className="button button-quiet button-icon search-trigger"
        aria-label={t(locale, "searchButton")}
        onClick={(event) => show(event.currentTarget)}
      >
        <Icon name="search" />
      </button>
      <form noValidate onSubmit={submit}>
        <button
          type="button"
          className="search-back"
          aria-label={t(locale, "back")}
          onClick={close}
        >
          <Icon name="back" size={21} />
        </button>
        <input
          type="search"
          name="q"
          ref={input}
          aria-invalid={invalid}
          aria-describedby={invalid && expanded ? errorId : undefined}
          enterKeyHint="search"
          autoComplete="off"
          value={draft}
          onChange={(event) => {
            setInvalid(false);
            setDraft(event.currentTarget.value);
          }}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          placeholder={t(locale, "searchPlaceholder")}
          aria-label={t(locale, "searchButton")}
          aria-keyshortcuts="/"
        />
        {draft ? (
          <button
            type="button"
            className="search-clear"
            aria-label={t(locale, "clearSearch")}
            onClick={() => {
              setDraft("");
              setInvalid(false);
              input.current?.focus();
            }}
          >
            <Icon name="close" size={16} />
          </button>
        ) : (
          <kbd aria-hidden="true">/</kbd>
        )}
        <button type="submit" className="search-submit" aria-label={t(locale, "searchButton")}>
          <Icon name="search" />
        </button>
        {invalid && expanded && (
          <p className="search-error" id={errorId} role="alert">
            {t(locale, "invalidSearch")}
          </p>
        )}
      </form>
    </search>
  );
}
