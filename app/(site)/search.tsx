import { usePathname, useSearchParams } from "next/navigation";
import {
  useContext,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { FeedNavigation } from "@/hooks/use-feed-navigation";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { parseTuneSearch, readFeedSearch } from "@/lib/tune-search";
import { Icon } from "@/components/ui/icon";

interface SearchProps {
  home: boolean;
  searching: boolean;
  composingRef: RefObject<boolean>;
  input: RefObject<HTMLInputElement | null>;
  onOpen: () => void;
  onClose: (cancel: boolean) => void;
}

export function Search({ home, searching, composingRef, input, onOpen, onClose }: SearchProps) {
  const params = useSearchParams();
  const uploading = usePathname() === "/upload";
  const { pending, navigate } = useContext(FeedNavigation)!;
  const q = home ? (params.get("q") ?? "") : "";
  const search = useMemo(() => readFeedSearch(q), [q]);
  const selected = home && pending ? pending : search.filters;
  const query = selected.query;
  const requestedSort = home ? (pending?.sort ?? params.get("sort")) : null;
  const sort =
    requestedSort === "latest" || requestedSort === "popular" ? requestedSort : undefined;
  const back = useRef<HTMLButtonElement>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  useImperativeHandle(input, () => fieldRef.current!, []);
  const [initialQuery] = useState(query);
  const previous = useRef({ query, pending });
  const [error, setError] = useState<"term" | "tag" | null>(null);
  const locale = useLocale();
  useLayoutEffect(() => {
    const last = previous.current;
    if (!uploading && (query !== last.query || (pending && pending !== last.pending))) {
      last.query = query;
      const field = fieldRef.current!;
      if (field.value !== query) field.value = query;
      setError(null);
    }
    last.pending = pending;
  }, [pending, query, uploading]);
  function cancel(restoreFocus: boolean) {
    fieldRef.current!.value = query;
    setError(null);
    onClose(restoreFocus);
  }
  const escape = useEffectEvent(cancel);
  useEffect(() => {
    if (!searching) return;
    function close(event: KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        composingRef.current ||
        !back.current?.offsetWidth ||
        document.querySelector("dialog[open], :popover-open")
      )
        return;
      event.preventDefault();
      escape(fieldRef.current!.form!.contains(document.activeElement));
    }
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [searching, composingRef]);
  return (
    <form
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- フォーム自体を検索ランドマークにし、狭幅ではヘッダー全体を占める。
      role="search"
      aria-label={t(locale, "searchButton")}
      className="search"
      onReset={(event) => {
        event.preventDefault();
        fieldRef.current!.value = "";
        setError(null);
        onClose(false);
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget) && !back.current?.offsetWidth)
          onClose(false);
      }}
      onSubmit={(event) => {
        if (event.defaultPrevented) return;
        event.preventDefault();
        if (composingRef.current) return;
        const field = fieldRef.current!;
        const filters = parseTuneSearch(field.value, selected.tags);
        if (typeof filters === "string") {
          setError(filters);
          field.focus();
          return;
        }
        if (field.value !== filters.query) field.value = filters.query;
        setError(null);
        onClose(false);
        if (home) {
          window.scrollTo(0, 0);
          document.getElementById("body")?.focus({ preventScroll: true });
        }
        navigate({ ...filters, sort });
      }}
    >
      <button
        type="button"
        ref={back}
        className="ib searchBack"
        aria-label={t(locale, "closeSearch")}
        title={t(locale, "closeSearch")}
        onClick={(event) => {
          if (!event.defaultPrevented) cancel(true);
        }}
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
      <label className="searchField">
        <input
          ref={fieldRef}
          type="search"
          name="q"
          placeholder={t(locale, "searchPlaceholder")}
          aria-label={t(locale, "searchLabel")}
          aria-describedby="searchProblem"
          aria-invalid={!!error}
          // ハイドレーション前の入力や変換中の文字列はブラウザーが保持する。
          defaultValue={initialQuery}
          enterKeyHint="search"
          autoComplete="off"
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
          }}
          onInput={() => setError(null)}
          onFocus={onOpen}
        />
      </label>
      <button
        type="button"
        className="ib erase"
        aria-label={t(locale, "clearSearch")}
        title={t(locale, "clearSearch")}
        onClick={(event) => {
          if (event.defaultPrevented) return;
          const field = fieldRef.current!;
          field.value = "";
          setError(null);
          field.focus();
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
