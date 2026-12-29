import { useSearchParams } from "next/navigation";
import { useContext, useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import { FeedNavigation } from "@/hooks/use-feed-navigation";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { parseTuneSearch } from "@/lib/tune-search";
import { Icon } from "@/components/ui/icon";

interface SearchProps {
  home: boolean;
  searching: boolean;
  input: RefObject<HTMLInputElement | null>;
  onOpen: () => void;
  onClose: (cancel: boolean) => void;
}

export function Search({ home, searching, input, onOpen, onClose }: SearchProps) {
  const params = useSearchParams();
  const { pending, navigate } = useContext(FeedNavigation)!;
  const query = home ? (pending?.query ?? params.get("q") ?? "") : "";
  const composing = useRef(false);
  const [lastQuery, setLastQuery] = useState(query);
  const [text, setText] = useState(query);
  const [error, setError] = useState(false);
  const locale = useLocale();
  if (query !== lastQuery) {
    setLastQuery(query);
    setText(query);
    setError(false);
  }
  function cancel() {
    setText(query);
    setError(false);
    onClose(true);
  }
  const escape = useEffectEvent(cancel);
  useEffect(() => {
    if (!searching) return;
    function close(event: KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        composing.current ||
        !window.matchMedia("(max-width:759px)").matches ||
        document.querySelector("dialog[open], :popover-open")
      )
        return;
      event.preventDefault();
      escape();
    }
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [searching]);
  return (
    <form
      aria-label={t(locale, "searchButton")}
      className="search"
      onBlurCapture={(event) => {
        if (
          !event.currentTarget.contains(event.relatedTarget) &&
          window.matchMedia("(min-width:760px)").matches
        )
          onClose(false);
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (composing.current) return;
        const field = input.current!;
        const filters = parseTuneSearch(text, home ? (pending?.tags ?? params.getAll("tag")) : []);
        if (!filters) {
          setError(true);
          field.focus();
          return;
        }
        const sort = home ? (pending?.sort ?? params.get("sort")) : null;
        setText(filters.query);
        setError(false);
        onClose(false);
        field.blur();
        navigate({
          ...filters,
          sort: sort === "latest" || sort === "popular" ? sort : undefined,
        });
      }}
    >
      <button
        type="button"
        className="ib searchBack"
        aria-label={t(locale, "closeSearch")}
        title={t(locale, "closeSearch")}
        onClick={cancel}
      >
        <Icon name="back" size={21} />
      </button>
      <button
        type="submit"
        className="ib searchButton"
        aria-label={t(locale, "runSearch")}
        title={t(locale, "runSearch")}
      >
        <Icon name="search" />
      </button>
      <input
        ref={input}
        type="search"
        name="q"
        placeholder={t(locale, "searchPlaceholder")}
        aria-label={t(locale, "searchLabel")}
        aria-describedby="searchProblem"
        aria-invalid={error}
        value={text}
        enterKeyHint="search"
        autoComplete="off"
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
        }}
        onChange={(event) => {
          setText(event.currentTarget.value);
          setError(false);
        }}
        onFocus={onOpen}
      />
      <button
        type="button"
        className="ib erase"
        aria-label={t(locale, "clearSearch")}
        title={t(locale, "clearSearch")}
        onClick={() => {
          setText("");
          setError(false);
          input.current!.focus();
        }}
      >
        <Icon name="close" size={16} />
      </button>
      <kbd>/</kbd>
      <span id="searchProblem" className="searchProblem" role="alert">
        {error && t(locale, "invalidSearch")}
      </span>
    </form>
  );
}
