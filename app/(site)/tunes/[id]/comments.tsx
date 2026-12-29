import { PageControls } from "@/components/catalog/page-controls";
import { useRef, useState, type FormEvent } from "react";
import { Dialog } from "@/components/ui/dialog";
import { DeleteButton } from "@/components/ui/delete-button";
import Link from "next/link";
import { usePages } from "@/hooks/use-pages";
import { tunes, type Page, type TuneCommentItem } from "cdk-blocks";
import { useCurrentUser } from "@/hooks/use-current-user";
import { useLocale } from "@/hooks/use-preferences";
import { PublishedDate } from "@/components/catalog/published-date";
import { t, type MessageKey } from "@/lib/i18n";
import { MAX_COMMENT_LENGTH } from "@/lib/validation/schemas";

interface TuneCommentsProps {
  tuneId: string;
  tuneOwnerId: string;
  initialComments: Page<TuneCommentItem> | null;
  published: boolean;
}

export function TuneComments({
  tuneId,
  tuneOwnerId,
  initialComments,
  published,
}: TuneCommentsProps) {
  const { problem, loading, user, recheckAccount } = useCurrentUser();
  const locale = useLocale();
  const {
    items: comments,
    loading: commentsLoading,
    failed,
    append,
    update,
    controls,
    total,
  } = usePages(initialComments, (cursor) =>
    tunes.listComments(tuneId, user?.deleting ? null : (user?.id ?? null), { cursor }),
  );
  const pending = useRef<{ user: string; body: string; requestId: string } | null>(null);
  const [body, setBody] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [writing, setWriting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = body.trim();
    if (!trimmed || !user || user.deleting || !published || submitting) return;

    setSubmitting(true);
    setError(null);
    try {
      if (pending.current?.body !== trimmed || pending.current.user !== user.id) {
        pending.current = { user: user.id, body: trimmed, requestId: crypto.randomUUID() };
      }
      const created = await tunes.addComment(user.id, {
        tuneId,
        body: trimmed,
        requestId: pending.current.requestId,
      });
      pending.current = null;
      append(created);
      setBody("");
      setWriting(false);
    } catch (error) {
      recheckAccount(error);
      setError("commentFailed");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (commentId: string) => {
    try {
      if (!user || user.deleting) return;
      setError(null);
      await tunes.deleteComment(user.id, commentId);
      update((prev) => prev.filter((c) => c.id !== commentId));
    } catch (error) {
      recheckAccount(error);
      setError("removalFailure");
    }
  };

  return (
    <section className="comments">
      <h2>
        {t(locale, "comments")} <span className="mono dim">{total}</span>
      </h2>
      {published && !commentsLoading && !failed && !loading && !problem && !user?.deleting && (
        <>
          <button
            type="button"
            className="commentBox"
            aria-haspopup={user ? "dialog" : undefined}
            popoverTarget={user ? undefined : "accountPanel"}
            onClick={
              user
                ? () => {
                    setError(null);
                    setWriting(true);
                  }
                : undefined
            }
          >
            {t(locale, "writeComment")}
          </button>
          {writing && user && (
            <Dialog
              title={t(locale, "comments")}
              initialFocus={input}
              locked={submitting}
              onDismiss={() => {
                setError(null);
                setWriting(false);
              }}
            >
              <form className="stack" onSubmit={handleSubmit}>
                <label>
                  {t(locale, "commentBody")}
                  <textarea
                    ref={input}
                    rows={3}
                    maxLength={MAX_COMMENT_LENGTH}
                    placeholder={t(locale, "writeComment")}
                    value={body}
                    disabled={submitting}
                    onChange={(e) => setBody(e.currentTarget.value)}
                  />
                </label>
                {error && <p role="alert">{t(locale, error)}</p>}
                <button className="primary" type="submit" disabled={submitting || !body.trim()}>
                  {t(locale, submitting ? "saving" : "postComment")}
                </button>
              </form>
            </Dialog>
          )}
        </>
      )}
      {!writing && error && <p role="alert">{t(locale, error)}</p>}
      {!commentsLoading && !failed && !comments.length && (
        <p className="dim">{t(locale, "noComments")}</p>
      )}
      {comments.map((comment) => (
        <div className="comment" key={comment.id}>
          <div className="line wrap">
            <Link href={"/users/" + encodeURIComponent(comment.author.username)}>
              {comment.author.displayName}
            </Link>
            <small>
              <PublishedDate date={comment.createdAt} locale={locale} />
            </small>
            {user &&
              !user.deleting &&
              (user.id === comment.author.id || user.id === tuneOwnerId) && (
                <DeleteButton
                  locale={locale}
                  subject={comment.body}
                  prompt={t(locale, "deleteCommentPrompt")}
                  onDelete={() => handleDelete(comment.id)}
                />
              )}
          </div>
          <p>{comment.body}</p>
        </div>
      ))}
      <PageControls {...controls} />
    </section>
  );
}
