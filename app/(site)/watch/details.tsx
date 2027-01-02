import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLayoutEffect, useRef, useState } from "react";
import { tunes, type TuneListItem } from "cdk-blocks";
import { LikeButton } from "@/components/catalog/like-button";
import { PublishedDate } from "@/components/catalog/published-date";
import { EditTune } from "@/components/publication/edit-tune";
import { Avatar } from "@/components/ui/avatar";
import { DeleteButton } from "@/components/ui/delete-button";
import { Dialog } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { LinkedText } from "@/components/ui/linked-text";
import { panelActivation, preventRepeatEnter } from "@/components/ui/panel-activation";
import { useCurrentUser } from "@/hooks/use-current-user";
import { watchHref } from "@/lib/tune-url";
import { useLocale } from "@/hooks/use-preferences";
import { downloadMidi } from "@/lib/audio";
import { formatBpm, formatCount } from "@/lib/format";
import { t } from "@/lib/i18n";
import { profileHref } from "@/lib/profile-path";
import { finishRemoval } from "@/lib/removal";
import { handleTuneAccessError } from "@/lib/tune-access";
import { feedHref } from "@/lib/tune-search";

interface DetailsProps {
  tune: TuneListItem;
  playbackOnly: boolean;
  liked?: boolean;
  owner: boolean;
  accountId: string | null;
  onUnavailable: () => void;
  onSaved: (tune: TuneListItem) => void;
}

export function Details({
  tune,
  playbackOnly,
  liked,
  owner,
  accountId,
  onUnavailable,
  onSaved,
}: DetailsProps) {
  const locale = useLocale();
  const router = useRouter();
  const { recheckAccount, isCurrentAccount } = useCurrentUser();
  const { author, id, title, tags, description } = tune;
  const published = tune.status === "published";
  const [action, setAction] = useState<"share" | "download" | null>(null);
  const close = () => setAction(null);
  async function remove() {
    if (!accountId || !isCurrentAccount()) return t(locale, "deleteFailed");
    try {
      const done = await finishRemoval(() => tunes.remove(accountId, id));
      if (isCurrentAccount()) router.replace(done ? "/" : "/settings?tab=tunes");
    } catch (error) {
      recheckAccount(error, "delete");
      return t(locale, "deleteFailed");
    }
  }

  return (
    <>
      <h1>{title}</h1>
      <div className="detailActions line">
        <div className="author line">
          <Link className="byline" href={profileHref(author.username)}>
            <Avatar username={author.username} image={author.avatar} />
            {author.displayName}
          </Link>
          {!published && <small>{t(locale, "visibilityDraftShort")}</small>}
        </div>
        <div className="interact line">
          {playbackOnly ? (
            <small>{t(locale, "smptePreview")}</small>
          ) : (
            <Link href={"/studio?v=" + encodeURIComponent(id)} className="primary">
              <Icon name="studio" />
              {t(locale, "openInStudio")}
            </Link>
          )}
          {published && (
            <>
              <LikeButton id={id} initial={liked} count={tune.likeCount} />
              <button
                type="button"
                className="minor"
                aria-haspopup="dialog"
                aria-label={t(locale, "share")}
                title={t(locale, "share")}
                {...panelActivation}
                onClick={() => setAction("share")}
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
            aria-label={t(locale, "downloadMidi")}
            title={t(locale, "downloadMidi")}
            {...panelActivation}
            onClick={() => setAction("download")}
          >
            <Icon name="download" />
            <span>MIDI</span>
          </button>
        </div>
      </div>
      {owner && (
        <div className="line ownerActions">
          <EditTune tune={tune} onSaved={onSaved} />
          <DeleteButton
            locale={locale}
            subject={title}
            prompt={t(locale, "confirmDeleteTune")}
            onDelete={remove}
          />
        </div>
      )}
      <div className="desc">
        <div className="facts">
          {formatCount(tune.playCount, locale, "view")}
          <span>·</span>
          <PublishedDate date={tune.publishedAt ?? tune.createdAt} locale={locale} />
          <span>·</span>
          <div className={tags.length > 0 ? "watchBpmWithTags" : undefined}>
            {formatBpm(tune.bpm)} BPM
          </div>
          {tags.map(({ slug, name }) => (
            <Link key={slug} href={feedHref({ query: "", tags: [slug] })} className="inlineTag">
              #{name}
            </Link>
          ))}
        </div>
        <p>
          <LinkedText text={description} />
        </p>
      </div>
      {action === "share" && published && <Share tune={tune} close={close} />}
      {action === "download" && (
        <Download tune={tune} accountId={accountId} onUnavailable={onUnavailable} close={close} />
      )}
    </>
  );
}

function Share({ tune, close }: { tune: TuneListItem; close: () => void }) {
  const locale = useLocale();
  const url = new URL(watchHref(tune.id), window.location.origin).href;
  const [result, setResult] = useState<"ready" | "copying" | "copied" | "manual">("ready");
  const copying = useRef(false);
  const manualInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (result === "manual") manualInput.current?.focus({ preventScroll: true });
  }, [result]);
  async function copy() {
    if (copying.current) return;
    copying.current = true;
    setResult("copying");
    try {
      await navigator.clipboard.writeText(url);
      setResult("copied");
    } catch {
      setResult("manual");
    } finally {
      copying.current = false;
    }
  }
  return (
    <Dialog title={t(locale, "share")} deferCloseEnter onDismiss={close}>
      <div className="info">
        <strong>{tune.title}</strong>
        <p aria-live="polite">
          {t(
            locale,
            result === "copied" ? "copiedUrl" : result === "manual" ? "manualCopy" : "shareIntro",
          )}
        </p>
      </div>
      {result === "manual" && (
        <span className="fieldFrame">
          <input
            ref={manualInput}
            type="url"
            readOnly
            aria-label={t(locale, "linkLabel")}
            value={url}
            onFocus={(event) => event.currentTarget.select()}
          />
        </span>
      )}
      {result === "ready" || result === "copying" ? (
        <button
          type="button"
          className="minor"
          aria-disabled={result === "copying" || undefined}
          aria-busy={result === "copying" || undefined}
          onKeyDown={preventRepeatEnter}
          onClick={() => void copy()}
        >
          {t(locale, "copyUrl")}
        </button>
      ) : (
        <button type="button" className="minor" onKeyDown={preventRepeatEnter} onClick={close}>
          {t(locale, "close")}
        </button>
      )}
    </Dialog>
  );
}

function Download({
  tune,
  accountId,
  onUnavailable,
  close,
}: Pick<DetailsProps, "tune" | "accountId" | "onUnavailable"> & { close: () => void }) {
  const locale = useLocale();
  const { recheckAccount } = useCurrentUser();
  const [state, setState] = useState<"ready" | "loading" | "failed">("ready");
  const active = useRef<AbortController | null>(null);
  const filename = tune.title + ".mid";
  useLayoutEffect(() => () => active.current?.abort(), []);

  async function save() {
    if (active.current) return;
    const request = new AbortController();
    active.current = request;
    const { signal } = request;
    setState("loading");
    try {
      const handle = await tunes.download(tune.id, accountId).catch((error) => {
        signal.throwIfAborted();
        recheckAccount(error);
        return handleTuneAccessError(error);
      });
      signal.throwIfAborted();
      if (!handle) return onUnavailable();
      const bytes = await downloadMidi(handle.getUrl(), signal);
      signal.throwIfAborted();
      const url = URL.createObjectURL(new Blob([bytes], { type: "audio/midi" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      close();
    } catch {
      if (!signal.aborted) setState("failed");
    } finally {
      active.current = null;
    }
  }

  return (
    <Dialog title={t(locale, "downloadMidi")} onDismiss={close}>
      <div className="info">
        <strong>{filename}</strong>
        <p>{t(locale, "downloadOriginal")}</p>
      </div>
      {state === "failed" && <p role="alert">{t(locale, "downloadFailed")}</p>}
      <button
        type="button"
        className="primary"
        aria-disabled={state === "loading" || undefined}
        aria-busy={state === "loading" || undefined}
        onKeyDown={preventRepeatEnter}
        onClick={() => void save()}
      >
        {t(
          locale,
          state === "loading" ? "loading" : state === "failed" ? "tryAgain" : "downloadMidi",
        )}
      </button>
    </Dialog>
  );
}
