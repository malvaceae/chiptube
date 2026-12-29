import { useRef, useLayoutEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { tunes, type TuneListItem } from "cdk-blocks";
import { PublishedDate } from "@/components/catalog/published-date";
import { LikeButton } from "@/components/catalog/like-button";
import { EditTune } from "@/components/publication/edit-tune";
import { Avatar } from "@/components/ui/avatar";
import { DeleteButton } from "@/components/ui/delete-button";
import { Dialog } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { useCurrentUser } from "@/hooks/use-current-user";
import { useLocale } from "@/hooks/use-preferences";
import { formatCount } from "@/lib/format";
import { handleTuneAccessError } from "@/lib/tune-access";
import { finishRemoval } from "@/lib/removal";
import { downloadMidi } from "@/lib/audio";
import { t } from "@/lib/i18n";

function Share({ tune, onDismiss }: { tune: TuneListItem; onDismiss: () => void }) {
  const locale = useLocale();
  const [state, setState] = useState<"ready" | "copying" | "copied" | "manual">("ready");
  const url = new URL("/tunes/" + tune.id, window.location.origin).href;
  const copy = async () => {
    setState("copying");
    try {
      await navigator.clipboard.writeText(url);
      setState("copied");
    } catch {
      setState("manual");
    }
  };
  return (
    <Dialog title={t(locale, "share")} onDismiss={onDismiss}>
      <div className="info">
        <strong>{tune.title}</strong>
        <p>
          <output>
            {t(
              locale,
              state === "copied" ? "copiedUrl" : state === "manual" ? "manualCopy" : "shareIntro",
            )}
          </output>
        </p>
      </div>
      {state === "manual" && (
        <input
          readOnly
          aria-label={t(locale, "linkLabel")}
          value={url}
          onFocus={(e) => e.currentTarget.select()}
        />
      )}
      {state === "ready" || state === "copying" ? (
        <button
          type="button"
          className="primary"
          disabled={state === "copying"}
          onClick={() => void copy()}
        >
          {t(locale, "copyUrl")}
        </button>
      ) : (
        <button type="button" className="minor" onClick={onDismiss}>
          {t(locale, "close")}
        </button>
      )}
    </Dialog>
  );
}

interface DetailsProps {
  tune: TuneListItem;
  isOwner: boolean;
  initialLike?: boolean;
  accountId: string | null;
  onSaved: (tune: TuneListItem) => void;
  onUnavailable: () => void;
}
export function Details({
  tune,
  isOwner,
  initialLike,
  accountId,
  onSaved,
  onUnavailable,
}: DetailsProps) {
  const router = useRouter(),
    locale = useLocale();
  const { recheckAccount } = useCurrentUser();
  const published = tune.status === "published";
  const [action, setAction] = useState<"share" | "download" | null>(null);
  const [busy, setBusy] = useState(false);
  const [downloadFailed, setDownloadFailed] = useState(false);
  const [deleteFailed, setDeleteFailed] = useState(false);
  const downloading = useRef<AbortController | null>(null);
  useLayoutEffect(
    () => () => {
      const active = downloading.current;
      active?.abort();
    },
    [],
  );
  const handleDownload = async () => {
    if (downloading.current) return;
    const controller = new AbortController();
    downloading.current = controller;
    setBusy(true);
    const { signal } = controller;
    setDownloadFailed(false);
    try {
      const file = await tunes.download(tune.id, accountId).catch((error) => {
        signal.throwIfAborted();
        recheckAccount(error);
        return handleTuneAccessError(error);
      });
      signal.throwIfAborted();
      if (!file) {
        onUnavailable();
        return;
      }
      const bytes = await downloadMidi(file.getUrl(), signal);
      const blob = new Blob([bytes], { type: "audio/midi" });
      signal.throwIfAborted();
      const anchor = document.createElement("a");
      anchor.href = URL.createObjectURL(blob);
      anchor.download = tune.title + ".mid";
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
      setAction(null);
    } catch {
      if (!signal.aborted) setDownloadFailed(true);
    } finally {
      if (downloading.current === controller) {
        downloading.current = null;
        setBusy(false);
      }
    }
  };

  const handleDelete = async () => {
    setDeleteFailed(false);
    try {
      const done = await finishRemoval(() => tunes.remove(tune.id));
      router.replace(done ? "/" : "/settings?tab=tunes");
    } catch (error) {
      recheckAccount(error);
      setDeleteFailed(true);
    }
  };
  return (
    <>
      <h1>{tune.title}</h1>
      <div className="detailActions line">
        <div className="author line">
          <Link href={"/users/" + encodeURIComponent(tune.author.username)} className="byline">
            <Avatar username={tune.author.username} />
            {tune.author.displayName}
          </Link>
          {!published && <small>{t(locale, "visibilityDraftShort")}</small>}
        </div>
        <div className="interact line">
          <Link href={"/studio?tune=" + encodeURIComponent(tune.id)} className="primary">
            <Icon name="studio" />
            {t(locale, "openInStudio")}
          </Link>
          {published && (
            <>
              <LikeButton
                key={String(initialLike !== undefined)}
                id={tune.id}
                initial={initialLike}
                count={tune.likeCount}
              />
              <button
                type="button"
                className="minor"
                aria-haspopup="dialog"
                onClick={() => setAction("share")}
                aria-label={t(locale, "share")}
              >
                <Icon name="share" />
                <span>{t(locale, "share")}</span>
              </button>
            </>
          )}
          <button
            type="button"
            className="minor"
            aria-haspopup="dialog"
            onClick={() => {
              setDownloadFailed(false);
              setAction("download");
            }}
            aria-label={t(locale, "downloadMidi")}
          >
            <Icon name="download" />
            <span>MIDI</span>
          </button>
        </div>
      </div>
      {published && action === "share" && <Share tune={tune} onDismiss={() => setAction(null)} />}
      {action === "download" && (
        <Dialog
          title={t(locale, "downloadMidi")}
          onDismiss={() => {
            downloading.current?.abort();
            downloading.current = null;
            setBusy(false);
            setAction(null);
          }}
        >
          <div className="info">
            <strong>{tune.title}.mid</strong>
            <p>{t(locale, "downloadOriginal")}</p>
          </div>
          {downloadFailed && <p role="alert">{t(locale, "downloadFailed")}</p>}
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => void handleDownload()}
          >
            {t(locale, busy ? "loading" : downloadFailed ? "tryAgain" : "downloadMidi")}
          </button>
        </Dialog>
      )}
      {deleteFailed && <p role="alert">{t(locale, "deleteFailed")}</p>}
      {isOwner && (
        <div className="line actions ownerActions">
          <EditTune tune={tune} onSaved={onSaved} />
          <DeleteButton
            locale={locale}
            subject={tune.title}
            prompt={t(locale, "confirmDeleteTune")}
            onDelete={handleDelete}
          />
        </div>
      )}
      <div className="desc">
        <div className="facts">
          {formatCount(tune.playCount, locale, "play")}
          <span>·</span>
          <PublishedDate date={tune.publishedAt ?? tune.createdAt} locale={locale} />
          <span>·</span>
          {tune.bpm} BPM
          {tune.tags.map((tag) => (
            <Link
              className="inlineTag"
              key={tag.slug}
              href={"/?tag=" + encodeURIComponent(tag.slug)}
            >
              #{tag.name}
            </Link>
          ))}
        </div>
        {tune.description && <p>{tune.description}</p>}
      </div>
    </>
  );
}
