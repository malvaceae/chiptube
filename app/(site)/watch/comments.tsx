import Link from "next/link";
import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { tunes, type TuneCommentItem, type TuneListItem } from "cdk-blocks";
import { PageControls } from "@/components/catalog/page-controls";
import { PublishedDate } from "@/components/catalog/published-date";
import { openAccount } from "@/components/shell/account-menu";
import { DeleteButton } from "@/components/ui/delete-button";
import { Dialog } from "@/components/ui/dialog";
import { LinkedText } from "@/components/ui/linked-text";
import { panelActivation, preventRepeatEnter } from "@/components/ui/panel-activation";
import { useCurrentUser } from "@/hooks/use-current-user";
import { usePages } from "@/hooks/use-pages";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import type { InitialPage } from "@/lib/pages";
import { profileHref } from "@/lib/profile-path";
import { MAX_COMMENT_LENGTH } from "@/lib/validation/schemas";

export function Comments({
  tune,
  initial,
}: {
  tune: TuneListItem;
  initial: InitialPage<TuneCommentItem> | null;
}) {
  const locale = useLocale();
  const { user, problem, recheckAccount, isCurrentAccount } = useCurrentUser();
  const accountId = user && !user.deleting ? user.id : null;
  const section = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const { items, total, controls, loading, failed, update, append } = usePages(initial, (cursor) =>
    tunes.listComments(tune.id, accountId, { cursor }),
  );
  const itemsRef = useRef(items);
  const focusAfterRemove = useRef<string | null>(null);
  const [draft, setDraft] = useState({ open: false, body: "" });
  const [pending, setPending] = useState<{ body: string; requestId: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitFailed, setSubmitFailed] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const canPost = tune.status === "published" && !user?.deleting && !problem && !loading && !failed;

  useLayoutEffect(() => {
    itemsRef.current = items;
    const target = focusAfterRemove.current;
    if (!target) return;
    focusAfterRemove.current = null;
    if (target !== "__empty__") {
      const selector = `[data-comment-id="${CSS.escape(target)}"]`;
      const nextControl =
        section.current?.querySelector<HTMLElement>(`${selector} .danger`) ??
        section.current?.querySelector<HTMLElement>(`${selector} a`);
      if (nextControl) {
        nextControl.focus({ preventScroll: true });
        return;
      }
    }
    heading.current?.focus({ preventScroll: true });
  }, [items]);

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
    if (!accountId || !isCurrentAccount()) return t(locale, "deleteFailed");
    try {
      await tunes.deleteComment(accountId, id);
    } catch (error) {
      recheckAccount(error, "delete");
      return t(locale, "deleteFailed");
    }
  }

  function commentDeleted(id: string) {
    if (!isCurrentAccount()) return;
    const current = itemsRef.current;
    const index = current.findIndex((comment) => comment.id === id);
    const next = index >= 0 ? (current[index + 1]?.id ?? current[index - 1]?.id) : undefined;
    focusAfterRemove.current = next ?? "__empty__";
    update((list) => list.filter((comment) => comment.id !== id));
  }

  const cannotSubmit = submitting || (!pending && !draft.body.trim());

  return (
    <section className="comments" ref={section}>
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
        <article key={id} data-comment-id={id}>
          <p>
            <LinkedText text={body} />
          </p>
          <div className="line dim">
            <Link href={profileHref(author.username)}>{author.displayName}</Link>
            <PublishedDate date={createdAt} locale={locale} />
            {accountId && (accountId === author.id || accountId === tune.author.id) && (
              <DeleteButton
                locale={locale}
                subject={body}
                prompt={t(locale, "deleteCommentPrompt")}
                onDelete={() => remove(id)}
                onDeleted={() => commentDeleted(id)}
              />
            )}
          </div>
        </article>
      ))}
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
              aria-disabled={cannotSubmit || undefined}
              aria-busy={submitting || undefined}
              onKeyDown={preventRepeatEnter}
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
