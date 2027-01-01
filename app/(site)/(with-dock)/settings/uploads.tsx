import Link from "next/link";
import {
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { tunes, users, type TuneListItem } from "cdk-blocks";
import { PageControls } from "@/components/catalog/page-controls";
import { EditTune, ChangeVisibility } from "@/components/publication/edit-tune";
import { Icon } from "@/components/ui/icon";
import { Notify } from "@/components/ui/notifications";
import { preventRepeatEnter } from "@/components/ui/panel-activation";
import { useCurrentUser } from "@/hooks/use-current-user";
import { usePages } from "@/hooks/use-pages";
import { useLocale } from "@/hooks/use-preferences";
import { onTunePublished } from "@/hooks/use-publication";
import { t, type MessageKey } from "@/lib/i18n";
import { finishRemoval } from "@/lib/removal";

export function Uploads({ id }: { id: string }) {
  const locale = useLocale();
  const notify = useContext(Notify);
  const { recheckAccount } = useCurrentUser();
  const { items, controls, loading, failed, update, reload } = usePages(null, (cursor) =>
    users.listMyTunes(id, { cursor }),
  );
  const [pending, setPending] = useState<string[]>([]);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const removingRef = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  const itemsRef = useRef(items);
  const focusAfterRemove = useRef<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState<MessageKey | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const removing = removingId !== null;
  const resumeButton = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      if (document.activeElement === button) {
        document.getElementById("body")?.focus({ preventScroll: true });
      }
    };
  }, []);

  const reloadUploads = useEffectEvent(() => reload());
  useEffect(
    () =>
      onTunePublished((accountId) => {
        if (accountId === id) reloadUploads();
      }),
    [id],
  );

  useLayoutEffect(() => {
    itemsRef.current = items;
    const target = focusAfterRemove.current;
    if (!target) return;
    focusAfterRemove.current = null;
    if (target !== "__empty__") {
      const nextButton = listRef.current?.querySelector<HTMLButtonElement>(
        `[data-tune-id="${CSS.escape(target)}"] .actions button`,
      );
      if (nextButton) {
        nextButton.focus({ preventScroll: true });
        return;
      }
    }
    document.getElementById("body")?.focus({ preventScroll: true });
  }, [items]);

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

  async function remove(tuneId: string, fromDialog = false): Promise<MessageKey | void> {
    if (removingRef.current) return fromDialog ? "removalInProgress" : undefined;
    removingRef.current = true;
    setRemovingId(tuneId);
    if (!fromDialog) setError(null);
    try {
      const done = await finishRemoval(() => tunes.remove(id, tuneId));
      if (fromDialog) {
        const current = itemsRef.current;
        const index = current.findIndex((tune) => tune.id === tuneId);
        const next = index >= 0 ? (current[index + 1]?.id ?? current[index - 1]?.id) : undefined;
        focusAfterRemove.current = next ?? "__empty__";
      }
      update((tunes) => tunes.filter((tune) => tune.id !== tuneId));
      if (!done) {
        setError("removalPending");
        if (fromDialog) notify("removalPending");
      }
    } catch (failure) {
      recheckAccount(failure, "delete");
      if (fromDialog) return "deleteFailed";
      setError("deleteFailed");
    } finally {
      removingRef.current = false;
      setRemovingId(null);
      setRetry((n) => n + 1);
    }
  }

  function updated(next: TuneListItem) {
    update((tunes) => tunes.map((tune) => (tune.id === next.id ? next : tune)));
    notify("tuneUpdated");
  }

  return (
    <div className="narrow stack" ref={listRef}>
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
          ref={resumeButton}
          type="button"
          className="minor danger"
          aria-disabled={removing || undefined}
          aria-busy={removing || undefined}
          onKeyDown={preventRepeatEnter}
          onClick={() => void remove(pending[0])}
        >
          {t(locale, removing ? "deletePending" : "resumeRemoval")} ({pending.length})
        </button>
      )}
      {error && <p role="alert">{t(locale, error)}</p>}
      {items.map((tune) => (
        <div className="file line" key={tune.id} data-tune-id={tune.id}>
          <Icon name="waves" size={24} />
          <div className="grow">
            <b>{tune.title}</b>
            <small>
              {t(locale, tune.status === "published" ? "visibilityPublic" : "visibilityDraft")}
            </small>
          </div>
          <div className="actions">
            <EditTune
              tune={tune}
              onSaved={updated}
              onDelete={() => remove(tune.id, true)}
              deleteBlocked={removingId && removingId !== tune.id ? "removalInProgress" : undefined}
            />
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
