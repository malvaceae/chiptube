"use client";

import { useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { usePages } from "@/components/tunes/use-pages";
import { tunes, type Page, type TuneCommentItem } from "cdk-blocks";
import { useCurrentUser } from "@/components/shell/current-user";
import { useLocale } from "@/components/shell/preferences";
import { formatRelativeDate } from "@/lib/format";
import { t } from "@/lib/i18n";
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
  const { problem, loading, user, signIn } = useCurrentUser();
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
    tunes.listComments(tuneId, user?.id ?? null, { cursor }),
  );
  const pending = useRef<{ user: string; body: string; requestId: string } | null>(null);
  const [body, setBody] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to post comment.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (commentId: string) => {
    try {
      if (!user) return;
      await tunes.deleteComment(user.id, commentId);
      update((prev) => prev.filter((c) => c.id !== commentId));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to delete comment.");
    }
  };

  return (
    <section aria-labelledby="comments-heading" className="space-y-4 border-t border-border pt-5">
      <div className="flex items-center gap-2">
        <h2 id="comments-heading" className="text-sm font-semibold text-text">
          {t(locale, "comments")}
        </h2>
        <span className="font-mono text-xs text-text-muted">{total}</span>
      </div>

      {commentsLoading ||
      failed ||
      !published ||
      loading ||
      problem ||
      user?.deleting ? null : user ? (
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-2">
          <textarea
            rows={2}
            maxLength={MAX_COMMENT_LENGTH}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={t(locale, "writeComment")}
            aria-label={t(locale, "writeComment")}
            className="w-full rounded-control border border-border bg-elevated px-3 py-2 text-sm text-text placeholder:text-text-muted"
          />
          {error && (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          )}
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={!body.trim() || submitting}
              className="cursor-pointer rounded-control bg-accent px-3.5 py-1.5 text-xs font-semibold text-on-color transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              {submitting ? t(locale, "loading") : t(locale, "postComment")}
            </button>
          </div>
        </form>
      ) : (
        <div className="flex items-center justify-between rounded-control border border-border bg-canvas px-3 py-2.5 text-xs text-text-muted">
          <span>{t(locale, "signInToComment")}</span>
          <button
            type="button"
            onClick={signIn}
            className="cursor-pointer rounded-control border border-border bg-elevated px-3 py-1 text-xs font-medium text-text hover:border-accent/60"
          >
            {t(locale, "signIn")}
          </button>
        </div>
      )}

      {commentsLoading ? (
        <p>{t(locale, "loading")}</p>
      ) : failed ? null : comments.length === 0 ? (
        <p className="py-4 text-center text-xs text-text-muted">{t(locale, "noComments")}</p>
      ) : (
        <ul className="divide-y divide-border">
          {comments.map((comment) => {
            const canDelete = user?.id === comment.author.id || user?.id === tuneOwnerId;
            return (
              <li key={comment.id} className="space-y-1 py-3 first:pt-1 last:pb-0">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <Link
                      href={`/users/${encodeURIComponent(comment.author.username)}`}
                      className="font-medium text-text hover:text-accent"
                    >
                      {comment.author.displayName}
                    </Link>
                    <span className="font-mono text-xs text-text-muted">
                      {formatRelativeDate(comment.createdAt)}
                    </span>
                  </div>
                  {canDelete && (
                    <button
                      type="button"
                      onClick={() => void handleDelete(comment.id)}
                      className="cursor-pointer text-xs text-text-muted hover:text-danger"
                    >
                      {t(locale, "delete")}
                    </button>
                  )}
                </div>
                <p className="text-sm whitespace-pre-wrap text-text-muted">{comment.body}</p>
              </li>
            );
          })}
        </ul>
      )}
      {controls}
    </section>
  );
}
