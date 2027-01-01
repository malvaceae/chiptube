import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { PopularTagItem } from "cdk-blocks";
import { useLocale } from "@/hooks/use-preferences";
import { Icon } from "@/components/ui/icon";
import { preventRepeatEnter } from "@/components/ui/panel-activation";
import { t } from "@/lib/i18n";
import { toggleTag } from "@/lib/tune-search";

interface Props {
  items: PopularTagItem[];
  selected: string[];
  onSelect: (tags: string[]) => void;
}

function reveal(list: HTMLElement, tag: Element) {
  const r = tag.getBoundingClientRect();
  const v = list.getBoundingClientRect();
  const gap = parseFloat(getComputedStyle(list).scrollPaddingInlineStart);
  if (r.left < v.left + gap) list.scrollLeft -= v.left + gap - r.left;
  else if (r.right > v.right - gap) list.scrollLeft += r.right - v.right + gap;
}
export function TagFilter({ items, selected, onSelect }: Props) {
  const ref = useRef<HTMLFieldSetElement>(null);
  const locale = useLocale();
  const [prev, setPrev] = useState(false);
  const [next, setNext] = useState(false);
  useLayoutEffect(() => {
    const list = ref.current!;
    const update = () => {
      const hasPrev = list.scrollLeft > 1;
      const hasNext = list.scrollLeft + list.clientWidth < list.scrollWidth - 1;
      const focused = document.activeElement;
      const target =
        !hasPrev && focused === list.previousElementSibling
          ? list.firstElementChild
          : !hasNext && focused === list.nextElementSibling
            ? list.lastElementChild
            : null;
      if (target instanceof HTMLElement) target.focus({ preventScroll: true });
      setPrev(hasPrev);
      setNext(hasNext);
    };
    const watch = new ResizeObserver(update);
    watch.observe(list);
    for (const child of list.children) watch.observe(child);
    list.addEventListener("scroll", update, { passive: true });
    update();
    return () => {
      watch.disconnect();
      list.removeEventListener("scroll", update);
    };
  }, [items]);
  function move(direction: number) {
    const list = ref.current!;
    const dist = Math.max(60, list.clientWidth - 92);
    list.scrollBy({
      left: dist * direction,
      behavior: matchMedia("(prefers-reduced-motion:reduce)").matches ? "instant" : "smooth",
    });
  }
  function arrow(event: KeyboardEvent<HTMLButtonElement>) {
    if (
      event.nativeEvent.isComposing ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey
    )
      return;
    preventRepeatEnter(event);
    const list = ref.current!;
    const current = event.currentTarget;
    const target =
      event.key === "ArrowRight"
        ? current.nextElementSibling
        : event.key === "ArrowLeft"
          ? current.previousElementSibling
          : event.key === "Home"
            ? list.firstElementChild
            : event.key === "End"
              ? list.lastElementChild
              : null;
    if (target instanceof HTMLElement) {
      event.preventDefault();
      target.focus({ preventScroll: true });
      reveal(list, target);
    }
  }
  return (
    <div className={"tagsWrap grow" + (prev ? " hasPrev" : "") + (next ? " hasNext" : "")}>
      <button
        type="button"
        className="ib tagArrow previous"
        title={t(locale, "prevTags")}
        aria-label={t(locale, "prevTags")}
        aria-controls="topics"
        disabled={!prev}
        onClick={() => move(-1)}
      >
        <Icon name="prev" size={17} />
      </button>
      <fieldset
        ref={ref}
        id="topics"
        className="tags line"
        aria-label={t(locale, "popularTags")}
        onFocusCapture={(event) => {
          if (event.target.matches(":focus-visible")) reveal(event.currentTarget, event.target);
        }}
      >
        <button
          type="button"
          className="tag"
          aria-pressed={!selected.length}
          onClick={() => onSelect([])}
          onKeyDown={arrow}
        >
          {t(locale, "allTags")}
        </button>
        {items.map(({ slug, name }) => (
          <button
            key={slug}
            type="button"
            className="tag"
            aria-pressed={selected.includes(slug)}
            onClick={() => onSelect(toggleTag(selected, slug))}
            onKeyDown={arrow}
          >
            #{name}
          </button>
        ))}
      </fieldset>
      <button
        type="button"
        className="ib tagArrow next"
        title={t(locale, "nextTags")}
        aria-label={t(locale, "nextTags")}
        aria-controls="topics"
        disabled={!next}
        onClick={() => move(1)}
      >
        <Icon name="next" size={17} />
      </button>
    </div>
  );
}
