import { useEffect, useState } from "react";
import Link from "next/link";
import { tunes, users, type UserProfile } from "cdk-blocks";
import { EditTune } from "@/components/publication/edit-tune";
import { PageControls } from "@/components/catalog/page-controls";
import { DeleteButton } from "@/components/ui/delete-button";
import { Icon } from "@/components/ui/icon";
import { usePages } from "@/hooks/use-pages";
import { useCurrentUser } from "@/hooks/use-current-user";
import { useLocale } from "@/hooks/use-preferences";
import { finishRemoval } from "@/lib/removal";
import { t, type MessageKey } from "@/lib/i18n";
export function Uploads({ user }: { user: UserProfile }) {
  const { recheckAccount } = useCurrentUser();
  const locale = useLocale();
  const {
    items,
    loading,
    failed,
    controls,
    update: setMyTunes,
  } = usePages(null, (cursor) => users.listMyTunes(user.id, { cursor }));
  const [tuneFeedback, setTuneFeedback] = useState<MessageKey | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<string[]>([]);
  const [removalError, setRemovalError] = useState(false);
  const [removalRevision, setRemovalRevision] = useState(0);
  useEffect(() => {
    if (user.deleting) return;
    let active = true;
    users.pendingRemovals(user.id).then(
      (ids) => {
        if (active) {
          setPendingRemoval(ids);
          setRemovalError(false);
        }
      },
      (error) => {
        if (active) {
          recheckAccount(error);
          setRemovalError(true);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [user.id, user.deleting, removalRevision, recheckAccount]);

  const handleDeleteTune = async (tuneId: string) => {
    setTuneFeedback(null);
    try {
      const done = await finishRemoval(() => tunes.remove(tuneId));
      if (!done) setTuneFeedback("removalPending");
      setMyTunes((prev) => prev.filter((item) => item.id !== tuneId));
    } catch (error) {
      recheckAccount(error);
      setTuneFeedback("deleteFailed");
    } finally {
      setRemovalRevision((value) => value + 1);
    }
  };

  return (
    <div className="narrow stack">
      <div className="info">
        <strong>{t(locale, "siteTunes")}</strong>
        <p>{t(locale, "siteTunesHint")}</p>
      </div>
      {removalError && (
        <button
          type="button"
          className="minor danger"
          onClick={() => setRemovalRevision((x) => x + 1)}
        >
          {t(locale, "removalFailure")} {t(locale, "tryAgain")}
        </button>
      )}
      {pendingRemoval.length > 0 && (
        <button
          type="button"
          className="minor danger"
          onClick={() => void handleDeleteTune(pendingRemoval[0])}
        >
          {t(locale, "resumeRemoval")} ({pendingRemoval.length})
        </button>
      )}
      {tuneFeedback && <output>{t(locale, tuneFeedback)}</output>}
      {items.map((tune) => (
        <div key={tune.id} className="file line">
          <Icon name="waves" size={24} />
          <div className="grow">
            <Link href={"/tunes/" + tune.id}>
              <b>{tune.title}</b>
            </Link>
            <small>
              {t(locale, tune.status === "draft" ? "visibilityDraft" : "visibilityPublic")}
            </small>
          </div>
          <div className="line actions">
            <EditTune
              tune={tune}
              onSaved={(updated) => {
                setMyTunes((list) => list.map((item) => (item.id === updated.id ? updated : item)));
                setTuneFeedback("tuneUpdated");
              }}
            />
            <DeleteButton
              locale={locale}
              subject={tune.title}
              prompt={t(locale, "confirmDeleteTune")}
              onDelete={() => handleDeleteTune(tune.id)}
            />
          </div>
        </div>
      ))}
      {!items.length && !loading && !failed && <p>{t(locale, "noUploadedTunes")}</p>}
      <PageControls {...controls} />
      <Link className="primary" href="/upload">
        {t(locale, "uploadMidiCta")}
      </Link>
    </div>
  );
}
