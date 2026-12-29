import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { useRouter } from "next/navigation";
import { Icon } from "@/components/ui/icon";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { feedHref, parseTuneSearch } from "@/lib/tune-search";
export function Search({
  query,
  tags,
  sort,
  children,
}: {
  query: string;
  tags: string[];
  sort: string | null;
  children: ReactNode;
}) {
  const router = useRouter();
  const locale = useLocale();
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const composing = useRef(false);
  const [draft, setDraft] = useState(query);
  const [invalid, setInvalid] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useLayoutEffect(() => {
    const header = input.current!.closest("header")!;
    header.classList.toggle("searching", expanded);
    return () => header.classList.remove("searching");
  }, [expanded]);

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
    router.push(
      feedHref({ ...search, sort: sort === "latest" || sort === "popular" ? sort : undefined }),
    );
  };
  return (
    <>
      <search className="search">
        <form noValidate onSubmit={submit}>
          <button
            className="ib searchBack"
            aria-label={t(locale, "back")}
            type="button"
            onClick={close}
          >
            <Icon name="back" size={21} />
          </button>
          <button type="submit" className="ib searchButton" aria-label={t(locale, "searchButton")}>
            <Icon name="search" size={18} />
          </button>
          <input
            type="search"
            name="q"
            placeholder={t(locale, "searchPlaceholder")}
            aria-label={t(locale, "searchLabel")}
            aria-describedby="searchProblem"
            aria-keyshortcuts="/"
            aria-invalid={invalid}
            enterKeyHint="search"
            autoComplete="off"
            ref={input}
            value={draft}
            onChange={(e) => {
              setDraft(e.currentTarget.value);
              setInvalid(false);
            }}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
          />
          <button
            type="button"
            className="ib erase"
            aria-label={t(locale, "clearSearch")}
            onClick={() => {
              setDraft("");
              setInvalid(false);
              input.current?.focus();
            }}
          >
            <Icon name="close" size={16} />
          </button>
          <kbd aria-hidden="true">/</kbd>
          <span id="searchProblem" className="searchProblem" role="alert">
            {invalid && expanded ? t(locale, "invalidSearch") : null}
          </span>
        </form>
      </search>
      <div className="end line">
        <button
          className="ib smSearch"
          ref={trigger}
          type="button"
          aria-label={t(locale, "searchButton")}
          onClick={(e) => show(e.currentTarget)}
        >
          <Icon name="search" />
        </button>
        {children}
      </div>
    </>
  );
}
