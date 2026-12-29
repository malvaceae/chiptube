import { users } from "cdk-blocks";
import { TuneCard } from "@/components/catalog/tune-card";
import { PageControls } from "@/components/catalog/page-controls";
import { usePages } from "@/hooks/use-pages";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";

export function Likes({ id }: { id: string }) {
  const locale = useLocale();
  const { items, loading, failed, controls } = usePages(null, (cursor) =>
    users.listMyLikes(id, { cursor }),
  );
  return (
    <>
      <div className="cards">
        {items.map((tune) => (
          <TuneCard key={tune.id} tune={tune} />
        ))}
      </div>
      {!items.length && !loading && !failed && <p>{t(locale, "noLikedTunes")}</p>}
      <PageControls {...controls} />
    </>
  );
}
