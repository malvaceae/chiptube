import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import { tunes, type Page, type TuneCommentItem, type TuneListItem } from "cdk-blocks";
import { PageControls } from "@/components/catalog/page-controls";
import { PublishedDate } from "@/components/catalog/published-date";
import { openAccount } from "@/components/shell/account-menu";
import { DeleteButton } from "@/components/ui/delete-button";
import { Dialog } from "@/components/ui/dialog";
import { useCurrentUser } from "@/hooks/use-current-user";
import { usePages } from "@/hooks/use-pages";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { MAX_COMMENT_LENGTH } from "@/lib/validation/schemas";

export function Comments({
  tune,
  initial,
}: {
  tune: TuneListItem;
  initial: Page<TuneCommentItem> | null;
}) {
  const locale = useLocale();
  const { user, problem, recheckAccount } = useCurrentUser();
  const accountId = user && !user.deleting ? user.id : null;
  const { items, total, controls, loading, failed, update, append } = usePages(initial, (cursor) =>
    tunes.listComments(tune.id, accountId, { cursor }),
  );
  const [writing, setWriting] = useState(false);
  const [reply, setReply] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitFailed, setSubmitFailed] = useState(false);
  const [deleteFailed, setDeleteFailed] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const pending = useRef<{ body: string; requestId: string } | null>(null);
  const canPost = tune.status === "published" && !user?.deleting && !problem && !loading && !failed;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = reply.trim();
    if (!accountId || !body || !canPost || submitting) return;
    setSubmitting(true);
    setSubmitFailed(false);
    try {
      // 通信断後、同じ本文の再送は同じ操作IDで重複を防ぐ。
      if (pending.current?.body !== body)
        pending.current = { body, requestId: crypto.randomUUID() };
      const comment = await tunes.addComment(accountId, { tuneId: tune.id, ...pending.current });
      pending.current = null;
      append(comment);
      setReply("");
      setWriting(false);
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
      <h2>
        {t(locale, "comments")} <span className="mono dim">{total ?? tune.commentCount}</span>
      </h2>
      {canPost && (
        <button
          type="button"
          className="commentBox"
          aria-haspopup={accountId ? "dialog" : undefined}
          onClick={() => {
            if (!accountId) return openAccount();
            setSubmitFailed(false);
            setWriting(true);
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
      {deleteFailed && <p role="alert">{t(locale, "removalFailure")}</p>}
      <PageControls {...controls} />
      {canPost && accountId && writing && (
        <Dialog
          title={t(locale, "comments")}
          initialFocus={input}
          locked={submitting}
          onDismiss={() => setWriting(false)}
        >
          <form className="stack" onSubmit={submit}>
            <label>
              {t(locale, "commentBody")}
              <textarea
                ref={input}
                id="reply"
                rows={3}
                maxLength={MAX_COMMENT_LENGTH}
                placeholder={t(locale, "writeComment")}
                value={reply}
                onChange={(e) => setReply(e.currentTarget.value)}
                disabled={submitting}
              />
            </label>
            {submitFailed && <p role="alert">{t(locale, "commentFailed")}</p>}
            <button type="submit" className="primary" disabled={submitting || !reply.trim()}>
              {t(locale, submitting ? "saving" : "postComment")}
            </button>
          </form>
        </Dialog>
      )}
    </section>
  );
}
