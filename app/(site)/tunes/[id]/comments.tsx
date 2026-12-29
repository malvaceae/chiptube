import { PageControls } from "@/components/catalog/page-controls";
import { useRef, useState, type FormEvent } from "react";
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

function focusComment(element: HTMLTextAreaElement | null) {
  element?.focus();
}
export function TuneComments({
  tuneId,
  tuneOwnerId,
  initialComments,
  published,
}: TuneCommentsProps) {
  const { problem, loading, user, signIn, recheckAccount } = useCurrentUser();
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

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = body.trim();
    if (!trimmed || !user || submitting) return;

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
      setBody((current) => (current.trim() === trimmed ? "" : current));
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

  const [writing, setWriting] = useState(false);
  return (
    <section className="comments">
      <h2>
        {t(locale, "comments")} <span className="mono dim">{total}</span>
      </h2>
      {published &&
        !commentsLoading &&
        !failed &&
        !loading &&
        !problem &&
        !user?.deleting &&
        (writing && user ? (
          <form className="stack" onSubmit={handleSubmit}>
            <textarea
              ref={focusComment}
              rows={2}
              maxLength={MAX_COMMENT_LENGTH}
              aria-label={t(locale, "writeComment")}
              placeholder={t(locale, "writeComment")}
              value={body}
              onChange={(e) => setBody(e.currentTarget.value)}
            />
            <div className="line actions">
              <button
                className="minor"
                type="button"
                onClick={() => setWriting(false)}
                disabled={submitting}
              >
                {t(locale, "cancel")}
              </button>
              <button className="primary" type="submit" disabled={submitting || !body.trim()}>
                {t(locale, submitting ? "loading" : "postComment")}
              </button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            className="commentBox"
            onClick={user ? () => setWriting(true) : signIn}
          >
            {t(locale, user ? "writeComment" : "signInToComment")}
          </button>
        ))}
      {error && <p role="alert">{t(locale, error)}</p>}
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
                <button
                  className="txtBtn danger"
                  type="button"
                  onClick={() => void handleDelete(comment.id)}
                >
                  {t(locale, "delete")}
                </button>
              )}
          </div>
          <p>{comment.body}</p>
        </div>
      ))}
      <PageControls {...controls} />
    </section>
  );
}
