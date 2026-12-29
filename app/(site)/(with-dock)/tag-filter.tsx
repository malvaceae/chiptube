import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import type { PopularTagItem } from "cdk-blocks";
import { Icon } from "@/components/ui/icon";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { toggleTag } from "@/lib/tune-search";

function showTag(tag: HTMLElement) {
  const list = tag.closest(".tags");
  if (!list) return;
  const r = tag.getBoundingClientRect(),
    v = list.getBoundingClientRect();
  const gap = innerWidth >= 760 ? 40 : 8;
  if (r.left < v.left + gap) list.scrollLeft -= v.left + gap - r.left;
  else if (r.right > v.right - gap) list.scrollLeft += r.right - v.right + gap;
}
function moveFocus(event: KeyboardEvent<HTMLButtonElement>) {
  if (
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey ||
    event.metaKey ||
    event.nativeEvent.isComposing
  )
    return;
  if (!(event.target instanceof HTMLButtonElement)) return;
  const dest = {
    ArrowRight: event.target.nextElementSibling,
    ArrowLeft: event.target.previousElementSibling,
    Home: event.currentTarget.parentElement?.firstElementChild,
    End: event.currentTarget.parentElement?.lastElementChild,
  };
  const next = dest[event.key as keyof typeof dest];
  if (next instanceof HTMLElement) {
    event.preventDefault();
    next.focus({ preventScroll: true });
    showTag(next);
  }
}
export function TagFilter({
  items,
  selected,
  onSelect,
}: {
  items: PopularTagItem[];
  selected: string[];
  onSelect: (tags: string[]) => void;
}) {
  const locale = useLocale();
  const ref = useRef<HTMLFieldSetElement>(null);
  const previous = useRef<HTMLButtonElement>(null),
    next = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const list = ref.current!,
      wrap = list.parentElement!;
    const prevButton = previous.current!,
      nextButton = next.current!;
    const bounds = () => {
      const start = list.scrollLeft > 1,
        end = list.scrollLeft + list.clientWidth < list.scrollWidth - 1;
      wrap.classList.toggle("hasPrev", start);
      wrap.classList.toggle("hasNext", end);
      prevButton.disabled = !start;
      nextButton.disabled = !end;
    };
    const watch = new ResizeObserver(bounds);
    watch.observe(list);
    for (const item of list.children) watch.observe(item);
    list.addEventListener("scroll", bounds, { passive: true });
    bounds();
    return () => {
      watch.disconnect();
      list.removeEventListener("scroll", bounds);
    };
  }, [items]);
  function move(direction: number) {
    const list = ref.current!,
      w = list.clientWidth;
    const dist = Math.max(60, w - 92);
    const left = Math.min(list.scrollWidth - w, Math.max(0, list.scrollLeft + dist * direction));
    list.scrollTo({
      left,
      behavior: matchMedia("(prefers-reduced-motion:reduce)").matches ? "instant" : "smooth",
    });
  }
  return (
    <div className="tagsWrap grow">
      <button
        type="button"
        ref={previous}
        className="ib tagArrow previous"
        aria-label={t(locale, "prevTags")}
        aria-controls="topics"
        onClick={() => move(-1)}
      >
        <Icon name="prev" size={17} />
      </button>
      <fieldset
        ref={ref}
        className="tags line"
        id="topics"
        aria-label={t(locale, "popularTags")}

        onFocusCapture={(e) => {
          if (e.target.matches(":focus-visible")) showTag(e.target);
        }}
      >
        <button
          type="button"
          className="tag"
          onKeyDown={moveFocus}
          aria-pressed={!selected.length}
          onClick={() => onSelect([])}
        >
          {t(locale, "allTags")}
        </button>
        {items.map(({ slug, name }) => (
          <button
            type="button"
            className="tag"
            onKeyDown={moveFocus}
            key={slug}
            aria-pressed={selected.includes(slug)}
            onClick={() => onSelect(toggleTag(selected, slug))}
          >
            #{name}
          </button>
        ))}
      </fieldset>
      <button
        type="button"
        ref={next}
        className="ib tagArrow next"
        aria-label={t(locale, "nextTags")}
        aria-controls="topics"
        onClick={() => move(1)}
      >
        <Icon name="next" size={17} />
      </button>
    </div>
  );
}
