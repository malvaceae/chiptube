import { usePathname, useSearchParams } from "next/navigation";
import {
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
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
  const uploading = usePathname() === "/upload";
  const { pending, navigate } = useContext(FeedNavigation)!;
  const q = home ? (params.get("q") ?? "") : "";
  const search = useMemo(() => parseTuneSearch(q), [q]);
  const selected = home ? (pending ?? (typeof search === "string" ? null : search)) : null;
  const query = selected?.query ?? q;
  const back = useRef<HTMLButtonElement>(null);
  const composing = useRef(false);
  const [lastQuery, setLastQuery] = useState(query);
  const [lastSelection, setLastSelection] = useState(pending);
  const [text, setText] = useState(query);
  const [error, setError] = useState<"term" | "tag" | null>(null);
  const locale = useLocale();
  if (pending !== lastSelection) setLastSelection(pending);
  if (!uploading && (query !== lastQuery || (pending && pending !== lastSelection))) {
    setLastQuery(query);
    setText(query);
    setError(null);
  }
  function cancel() {
    setText(query);
    setError(null);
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
        !back.current?.offsetWidth ||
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
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- フォーム自体を検索ランドマークにし、狭幅ではヘッダー全体を占める。
      role="search"
      aria-label={t(locale, "searchButton")}
      className="search"
      onReset={() => {
        setText("");
        setError(null);
        onClose(false);
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget) && !back.current?.offsetWidth)
          onClose(false);
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (composing.current) return;
        const field = input.current!;
        const filters = parseTuneSearch(text, selected?.tags);
        if (typeof filters === "string") {
          setError(filters);
          field.focus();
          return;
        }
        const sort = home ? (pending?.sort ?? params.get("sort")) : null;
        setText(filters.query);
        setError(null);
        onClose(false);
        if (home) {
          window.scrollTo(0, 0);
          document.getElementById("body")?.focus({ preventScroll: true });
        }
        navigate({
          ...filters,
          sort: sort === "latest" || sort === "popular" ? sort : undefined,
        });
      }}
    >
      <button
        type="button"
        ref={back}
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
        aria-invalid={!!error}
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
          setError(null);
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
          setError(null);
          input.current!.focus();
        }}
      >
        <Icon name="close" size={16} />
      </button>
      <kbd>/</kbd>
      <span id="searchProblem" className="searchProblem" role="alert">
        {error && t(locale, error === "term" ? "invalidSearchTerm" : "invalidSearchTag")}
      </span>
    </form>
  );
}
