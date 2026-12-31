import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import { tunes, type TuneCommentItem, type TuneListItem } from "cdk-blocks";
import { PageControls } from "@/components/catalog/page-controls";
import { PublishedDate } from "@/components/catalog/published-date";
import { openAccount } from "@/components/shell/account-menu";
import { DeleteButton } from "@/components/ui/delete-button";
import { Dialog } from "@/components/ui/dialog";
import { panelActivation } from "@/components/ui/panel-activation";
import { useCurrentUser } from "@/hooks/use-current-user";
import { usePages } from "@/hooks/use-pages";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import type { InitialPage } from "@/lib/pages";
import { MAX_COMMENT_LENGTH } from "@/lib/validation/schemas";

export function Comments({
  tune,
  initial,
}: {
  tune: TuneListItem;
  initial: InitialPage<TuneCommentItem> | null;
}) {
  const locale = useLocale();
  const { user, problem, recheckAccount } = useCurrentUser();
  const accountId = user && !user.deleting ? user.id : null;
  const heading = useRef<HTMLHeadingElement>(null);
  const { items, total, controls, loading, failed, update, append } = usePages(initial, (cursor) =>
    tunes.listComments(tune.id, accountId, { cursor }),
  );
  const [draft, setDraft] = useState({ open: false, body: "" });
  const [pending, setPending] = useState<{ body: string; requestId: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitFailed, setSubmitFailed] = useState(false);
  const [deleteFailed, setDeleteFailed] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const canPost = tune.status === "published" && !user?.deleting && !problem && !loading && !failed;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = pending?.body ?? draft.body.trim();
    if (!accountId || !body || !canPost || submitting) return;
    setSubmitting(true);
    setSubmitFailed(false);
    try {
      // 通信断後、同じ本文の再送は同じ操作IDで重複を防ぐ。
      const post = pending ?? { body, requestId: crypto.randomUUID() };
      if (!pending) {
        setPending(post);
        setDraft({ open: true, body: "" });
      }
      input.current?.focus();
      const comment = await tunes.addComment(accountId, { tuneId: tune.id, ...post });
      append(comment);
      setPending(null);
      setDraft((current) => (current.body ? current : { open: false, body: "" }));
    } catch (error) {
      recheckAccount(error);
      setSubmitFailed(true);
    } finally {
      setSubmitting(false);
    }
  }

  async function remove(id: string) {
    if (!accountId) return;
    setDeleteFailed(false);
    try {
      await tunes.deleteComment(accountId, id);
      update((list) => list.filter((comment) => comment.id !== id));
    } catch (error) {
      recheckAccount(error);
      setDeleteFailed(true);
    }
  }

  return (
    <section className="comments">
      <h2 ref={heading} tabIndex={-1}>
        {t(locale, "comments")} <span className="mono dim">{total ?? tune.commentCount}</span>
      </h2>
      {canPost && (
        <button
          type="button"
          className="commentBox"
          aria-haspopup={accountId ? "dialog" : undefined}
          {...panelActivation}
          onClick={() => {
            if (!accountId) return openAccount();
            setDraft({ ...draft, open: true });
          }}
        >
          {t(locale, "writeComment")}
        </button>
      )}
      {items.map(({ author, body, createdAt, id }) => (
        <article key={id}>
          <p>{body}</p>
          <div className="line dim">
            <Link href={"/users/" + encodeURIComponent(author.username)}>{author.displayName}</Link>
            <PublishedDate date={createdAt} locale={locale} />
            {accountId && (accountId === author.id || accountId === tune.author.id) && (
              <DeleteButton
                locale={locale}
                subject={body}
                prompt={t(locale, "deleteCommentPrompt")}
                onDelete={() => remove(id)}
              />
            )}
          </div>
        </article>
      ))}
      {deleteFailed && <p role="alert">{t(locale, "deleteFailed")}</p>}
      <PageControls {...controls} retryHeading={failed ? heading : undefined} />
      {canPost && accountId && draft.open && (
        <Dialog
          title={t(locale, "comments")}
          initialFocus={input}
          locked={submitting}
          onDismiss={() => setDraft({ ...draft, open: false })}
        >
          <form className="stack" onSubmit={submit}>
            <label>
              {t(locale, pending ? "commentNext" : "commentBody")}
              <textarea
                ref={input}
                id="reply"
                rows={3}
                maxLength={MAX_COMMENT_LENGTH}
                placeholder={t(locale, "writeComment")}
                value={draft.body}
                onChange={(e) => setDraft({ open: true, body: e.currentTarget.value })}
              />
            </label>
            {pending && (
              <div className="info">
                {submitFailed ? (
                  <strong role="alert">{t(locale, "commentUnconfirmed")}</strong>
                ) : (
                  <output>{t(locale, "commentPosting")}</output>
                )}
                <p>{pending.body}</p>
              </div>
            )}
            {submitFailed && !pending && <p role="alert">{t(locale, "commentFailed")}</p>}
            <button
              type="submit"
              className="primary"
              disabled={submitting || (!pending && !draft.body.trim())}
            >
              {t(locale, submitting ? "commentPosting" : pending ? "commentRetry" : "postComment")}
            </button>
            {submitFailed && pending && (
              <button
                type="button"
                className="minor"
                onClick={() => {
                  setPending(null);
                  setSubmitFailed(false);
                  input.current?.focus();
                }}
              >
                {t(locale, "commentDismiss")}
              </button>
            )}
          </form>
        </Dialog>
      )}
    </section>
  );
}
