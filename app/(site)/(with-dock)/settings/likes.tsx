import { users } from "cdk-blocks";
import { PageControls } from "@/components/catalog/page-controls";
import { TuneCard } from "@/components/catalog/tune-card";
import { useLocale } from "@/hooks/use-preferences";
import { usePages } from "@/hooks/use-pages";
import { t } from "@/lib/i18n";

export function Likes({ id }: { id: string }) {
  const locale = useLocale();
  const { items, controls, loading, failed, update } = usePages(null, (cursor) =>
    users.listMyLikes(id, { cursor }),
  );
  return (
    <>
      <div className="cards">
        {items.map((tune) => (
          <TuneCard
            key={tune.id}
            tune={tune}
            onUnlike={() => update((rows) => rows.filter((item) => item.id !== tune.id))}
          />
        ))}
      </div>
      {!items.length && !loading && !failed && <p>{t(locale, "noLikedTunes")}</p>}
      <PageControls {...controls} />
    </>
  );
}
