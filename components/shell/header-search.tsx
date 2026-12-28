import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Icon } from "@/components/ui/icon";
import { t } from "@/lib/i18n";
import { feedHref, parseTuneSearch } from "@/lib/tune-search";
import { useLocale } from "./preferences";

export function HeaderSearch() {
  const path = usePathname();
  const params = useSearchParams();
  const router = useRouter();
  const locale = useLocale();
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const composing = useRef(false);
  const query = path === "/" ? (params.get("q") ?? "") : "";
  const [draft, setDraft] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);

  const show = useCallback((from: HTMLElement) => {
    origin.current = from;
    flushSync(() => setExpanded(true));
    input.current?.focus();
    input.current?.select();
  }, []);

  const close = useCallback(() => {
    const previous = origin.current;
    origin.current = null;
    input.current?.setCustomValidity("");
    flushSync(() => {
      setDraft(null);
      setExpanded(false);
    });
    if (previous?.isConnected && previous !== document.body && previous.offsetWidth)
      previous.focus();
    else if (trigger.current?.offsetWidth) trigger.current.focus();
    else input.current?.blur();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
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
        !target.closest("input,textarea,select,dialog,button,a,[popover]")
      ) {
        event.preventDefault();
        show(target);
      }
    };
    const onFocus = (event: FocusEvent) => {
      if (event.target instanceof Node && !input.current?.form?.contains(event.target)) {
        origin.current = null;
        setExpanded(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("focusin", onFocus);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("focusin", onFocus);
    };
  }, [close, show]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (composing.current) return;
    const search = parseTuneSearch(draft ?? query, path === "/" ? params.getAll("tag") : []);
    if (!search) {
      input.current?.setCustomValidity(t(locale, "invalidSearch"));
      input.current?.reportValidity();
      return;
    }
    const sort = path === "/" ? params.get("sort") : null;
    setDraft(null);
    setExpanded(false);
    origin.current = null;
    input.current?.blur();
    router.push(
      feedHref({ ...search, sort: sort === "popular" || sort === "latest" ? sort : undefined }),
    );
  };

  return (
    <search className="header-search" data-expanded={expanded}>
      <button
        ref={trigger}
        type="button"
        className="button button-icon button-quiet ml-auto md:hidden"
        aria-label={t(locale, "searchButton")}
        onClick={(event) => show(event.currentTarget)}
      >
        <Icon name="search" />
      </button>
      <form noValidate onSubmit={submit}>
        <button
          type="button"
          className="button button-icon button-quiet md:hidden"
          aria-label={t(locale, "back")}
          onClick={close}
        >
          <Icon name="back" />
        </button>
        <div className="relative flex min-w-0 flex-1 items-center">
          <input
            type="search"
            ref={input}
            className="field w-full pr-(--control-height)"
            value={draft ?? query}
            onChange={(event) => {
              event.currentTarget.setCustomValidity("");
              setDraft(event.currentTarget.value);
            }}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
            onFocus={() => setExpanded(true)}
            placeholder={t(locale, "searchPlaceholder")}
            aria-label={t(locale, "searchButton")}
            aria-keyshortcuts="/"
          />
          {(draft ?? query) && (
            <button
              type="button"
              className="button button-quiet button-icon absolute right-0 focus-visible:-outline-offset-4"
              aria-label={t(locale, "clearSearch")}
              onClick={() => {
                setDraft("");
                input.current?.setCustomValidity("");
                input.current?.focus();
              }}
            >
              <Icon name="close" />
            </button>
          )}
        </div>
        <button type="submit" aria-label={t(locale, "searchButton")} className="button button-icon">
          <Icon name="search" />
        </button>
      </form>
    </search>
  );
}
