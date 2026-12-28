import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { PopularTagItem } from "cdk-blocks";
import { Icon } from "@/components/ui/icon";
import { useLocale } from "@/components/shell/preferences";
import { t } from "@/lib/i18n";
import { toggleTag } from "@/lib/tune-search";

export function PopularTags({
  items,
  selected,
  onSelect,
}: {
  items: PopularTagItem[];
  selected: string[];
  onSelect: (tags: string[]) => void;
}) {
  const locale = useLocale();
  const id = useId();
  const list = useRef<HTMLFieldSetElement>(null);
  const [prev, setPrev] = useState(false);
  const [next, setNext] = useState(false);
  const update = useCallback(() => {
    const element = list.current;
    if (!element) return;
    setPrev(element.scrollLeft > 1);
    setNext(element.scrollWidth - element.clientWidth - element.scrollLeft > 1);
  }, []);
  useEffect(() => {
    const element = list.current;
    if (!element) return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    return () => observer.disconnect();
  }, [items, update]);
  const move = (direction: number) => {
    const element = list.current;
    if (element) element.scrollBy({ left: direction * Math.max(80, element.clientWidth - 96) });
  };
  return (
    <div className="tag-strip" data-prev={prev} data-next={next}>
      <button
        type="button"
        className="tag-arrow left-0"
        aria-label={t(locale, "prevTags")}
        disabled={!prev}
        aria-controls={id}
        onClick={() => move(-1)}
      >
        <Icon name="prev" size={17} />
      </button>
      <fieldset
        id={id}
        className="tag-options"
        ref={list}
        onScroll={update}
        aria-label={t(locale, "popularTags")}
      >
        <button type="button" aria-pressed={selected.length === 0} onClick={() => onSelect([])}>
          {t(locale, "allTags")}
        </button>
        {items.map((tag) => (
          <button
            key={tag.slug}
            type="button"
            aria-pressed={selected.includes(tag.slug)}
            onClick={() => onSelect(toggleTag(selected, tag.slug))}
          >
            #{tag.name}
          </button>
        ))}
      </fieldset>
      <button
        type="button"
        className="tag-arrow right-0"
        aria-label={t(locale, "nextTags")}
        disabled={!next}
        aria-controls={id}
        onClick={() => move(1)}
      >
        <Icon name="next" size={17} />
      </button>
    </div>
  );
}
