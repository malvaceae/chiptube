import Link from "next/link";
import { usePathname } from "next/navigation";
import { useContext, useEffect, useState } from "react";
import { tunes, users, type TuneListItem } from "cdk-blocks";
import { PageControls } from "@/components/catalog/page-controls";
import { EditTune, ChangeVisibility } from "@/components/publication/edit-tune";
import { Icon } from "@/components/ui/icon";
import { Notify } from "@/components/ui/notifications";
import { useCurrentUser } from "@/hooks/use-current-user";
import { usePages } from "@/hooks/use-pages";
import { useLocale } from "@/hooks/use-preferences";
import { t, type MessageKey } from "@/lib/i18n";
import { finishRemoval } from "@/lib/removal";

export function Uploads({ id }: { id: string }) {
  const locale = useLocale();
  const notify = useContext(Notify);
  const { recheckAccount } = useCurrentUser();
  const current = usePathname() === "/settings";
  const { items, controls, loading, failed, update } = usePages(
    null,
    (cursor) => users.listMyTunes(id, { cursor }),
    current,
  );
  const [pending, setPending] = useState<string[]>([]);
  const [removing, setRemoving] = useState(false);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState<MessageKey | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let live = true;
    void users.pendingRemovals(id).then(
      (ids) => {
        if (live) {
          setPending(ids);
          setUnavailable(false);
        }
      },
      (failure) => {
        if (live) {
          recheckAccount(failure);
          setUnavailable(true);
        }
      },
    );
    return () => {
      live = false;
    };
  }, [id, retry, recheckAccount]);

  async function remove(tuneId: string) {
    if (removing) return;
    setRemoving(true);
    setError(null);
    try {
      const done = await finishRemoval(() => tunes.remove(id, tuneId));
      update((tunes) => tunes.filter((tune) => tune.id !== tuneId));
      if (!done) setError("removalPending");
    } catch (failure) {
      recheckAccount(failure);
      setError("deleteFailed");
    } finally {
      setRemoving(false);
      setRetry((n) => n + 1);
    }
  }

  function updated(next: TuneListItem) {
    update((tunes) => tunes.map((tune) => (tune.id === next.id ? next : tune)));
    notify("tuneUpdated");
  }

  return (
    <div className="narrow stack">
      <div className="info">
        <strong>{t(locale, "siteTunes")}</strong>
        <p>{t(locale, "siteTunesHint")}</p>
      </div>
      {unavailable && (
        <button type="button" className="minor" onClick={() => setRetry((n) => n + 1)}>
          {t(locale, "removalFailure")} {t(locale, "tryAgain")}
        </button>
      )}
      {pending.length > 0 && (
        <button
          type="button"
          className="minor danger"
          disabled={removing}
          onClick={() => void remove(pending[0])}
        >
          {t(locale, "resumeRemoval")} ({pending.length})
        </button>
      )}
      {error && <p role="alert">{t(locale, error)}</p>}
      {items.map((tune) => (
        <div className="file line" key={tune.id}>
          <Icon name="waves" size={24} />
          <div className="grow">
            <b>{tune.title}</b>
            <small>
              {t(locale, tune.status === "published" ? "visibilityPublic" : "visibilityDraft")}
            </small>
          </div>
          <div className="actions">
            <EditTune tune={tune} onSaved={updated} onDelete={() => remove(tune.id)} />
            <ChangeVisibility tune={tune} onSaved={updated} />
          </div>
        </div>
      ))}
      {!items.length && !loading && !failed && <p>{t(locale, "noUploadedTunes")}</p>}
      <PageControls {...controls} />
      <Link href="/upload" scroll={false} className="primary">
        {t(locale, "uploadMidiCta")}
      </Link>
    </div>
  );
}
