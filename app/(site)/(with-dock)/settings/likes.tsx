import { useLayoutEffect, useRef } from "react";
import { users } from "cdk-blocks";
import { PageControls } from "@/components/catalog/page-controls";
import { TuneCard } from "@/components/catalog/tune-card";
import { useLocale } from "@/hooks/use-preferences";
import { usePages } from "@/hooks/use-pages";
import { t } from "@/lib/i18n";

export function Likes({ id }: { id: string }) {
  const locale = useLocale();
  const cardsRef = useRef<HTMLDivElement>(null);
  const { items, controls, loading, failed, update } = usePages(null, (cursor) =>
    users.listMyLikes(id, { cursor }),
  );
  const itemsRef = useRef(items);
  const focusAfterUnlike = useRef<string | null>(null);

  useLayoutEffect(() => {
    itemsRef.current = items;
    const target = focusAfterUnlike.current;
    if (!target) return;
    focusAfterUnlike.current = null;
    if (target !== "__empty__") {
      const nextButton = cardsRef.current?.querySelector<HTMLButtonElement>(
        `[data-tune-id="${CSS.escape(target)}"] .more`,
      );
      if (nextButton) {
        nextButton.focus({ preventScroll: true });
        return;
      }
    }
    document.getElementById("body")?.focus({ preventScroll: true });
  }, [items]);

  function handleUnlike(tuneId: string) {
    const card = cardsRef.current?.querySelector(`[data-tune-id="${CSS.escape(tuneId)}"]`);
    const active = document.activeElement;
    // 解除中にメニューを閉じて別の欄へ移っていた場合はフォーカスを奪わない。
    if (active === document.body || (active instanceof Node && !!card?.contains(active))) {
      const current = itemsRef.current;
      const index = current.findIndex((item) => item.id === tuneId);
      const next = index >= 0 ? (current[index + 1]?.id ?? current[index - 1]?.id) : undefined;
      focusAfterUnlike.current = next ?? "__empty__";
    }
    update((rows) => rows.filter((item) => item.id !== tuneId));
  }

  return (
    <>
      <div className="cards" ref={cardsRef}>
        {items.map((tune) => (
          <TuneCard key={tune.id} tune={tune} onUnlike={() => handleUnlike(tune.id)} />
        ))}
      </div>
      {!items.length && !loading && !failed && <p>{t(locale, "noLikedTunes")}</p>}
      <PageControls {...controls} />
    </>
  );
}
