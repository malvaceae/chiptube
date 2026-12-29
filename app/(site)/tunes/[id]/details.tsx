import { useRef, useLayoutEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { tunes, type TuneListItem } from "cdk-blocks";
import { PublishedDate } from "@/components/catalog/published-date";
import { LikeButton } from "@/components/catalog/like-button";
import { EditTune } from "@/components/publication/edit-tune";
import { Avatar } from "@/components/ui/avatar";
import { DeleteButton } from "@/components/ui/delete-button";
import { Icon } from "@/components/ui/icon";
import { useCurrentUser } from "@/hooks/use-current-user";
import { useLocale } from "@/hooks/use-preferences";
import { formatCount } from "@/lib/format";
import { handleTuneAccessError } from "@/lib/tune-access";
import { finishRemoval } from "@/lib/removal";
import { downloadMidi } from "@/lib/audio";
import { t, type MessageKey } from "@/lib/i18n";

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
  const [busy, setBusy] = useState(false);
  const downloading = useRef<AbortController | null>(null);
  const [manualShare, setManualShare] = useState("");
  useLayoutEffect(
    () => () => {
      const active = downloading.current;
      active?.abort();
    },
    [],
  );
  const [copied, setCopied] = useState(false);
  const [actionError, setActionError] = useState<MessageKey | null>(null);
  const handleShare = async () => {
    if (tune?.status !== "published") return;
    const url = new URL("/tunes/" + tune.id, window.location.origin).href;
    try {
      await navigator.clipboard.writeText(url);
      setManualShare("");
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setManualShare(url);
    }
  };

  const handleDownload = async () => {
    if (!tune || downloading.current) return;
    const controller = new AbortController();
    downloading.current = controller;
    setBusy(true);
    const { signal } = controller;
    setActionError(null);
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
    } catch {
      if (!signal.aborted) setActionError("downloadFailed");
    } finally {
      downloading.current = null;
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!tune) return;
    try {
      const done = await finishRemoval(() => tunes.remove(tune.id));
      router.replace(done ? "/" : "/settings?tab=tunes");
    } catch (error) {
      recheckAccount(error);
      setActionError("deleteFailed");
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
                onClick={() => void handleShare()}
                aria-label={t(locale, "share")}
              >
                <Icon name={copied ? "check" : "share"} />
                <span>{t(locale, copied ? "copiedUrl" : "share")}</span>
              </button>
            </>
          )}
          <button
            type="button"
            className="minor"
            disabled={busy}
            onClick={() => void handleDownload()}
            aria-label={t(locale, "downloadMidi")}
          >
            <Icon name="download" />
            <span>MIDI</span>
          </button>
        </div>
      </div>
      {manualShare && (
        <input
          aria-label={t(locale, "linkLabel")}
          value={manualShare}
          onFocus={(e) => e.target.select()}
          readOnly
        />
      )}
      {actionError && <p role="alert">{t(locale, actionError)}</p>}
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
