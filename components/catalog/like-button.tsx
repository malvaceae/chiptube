import { openAccount } from "@/components/shell/account-menu";
import { use, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { tunes } from "cdk-blocks";
import { useCurrentUser } from "@/hooks/use-current-user";
import { useLocale } from "@/hooks/use-preferences";
import { Notify } from "@/components/ui/notifications";
import { Icon } from "@/components/ui/icon";
import { preventRepeatEnter } from "@/components/ui/panel-activation";
import { t } from "@/lib/i18n";
import type { CardLike } from "@/lib/card-like";

export function LikeButton({
  id,
  initial,
  count,
  cardLike,
  onDismiss,
  onUnlike,
}: {
  id: string;
  initial?: boolean;
  count?: number;
  cardLike?: CardLike;
  onDismiss?: () => void;
  onUnlike?: () => void;
}) {
  const { user, loading, problem, recheckAccount, isCurrentAccount } = useCurrentUser();
  const locale = useLocale();
  const notify = use(Notify);
  const [liked, setLiked] = useState(initial);
  const [syncedInitial, setSyncedInitial] = useState(initial);
  if (initial !== syncedInitial) {
    setSyncedInitial(initial);
    if (initial !== undefined) setLiked(initial);
  }
  const [total, setTotal] = useState(count);
  const [syncedCount, setSyncedCount] = useState(count);
  if (count !== syncedCount) {
    setSyncedCount(count);
    if (count !== undefined) setTotal(count);
  }
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const button = useRef<HTMLButtonElement>(null);
  const submitting = useRef(false);
  const account = user && !user.deleting ? user.id : null;
  const checking = !!account && liked === undefined && !failed;
  const unavailable = loading || !!problem || !!user?.deleting || pending || checking;
  useEffect(() => {
    if (!account || count !== undefined) return;
    let alive = true;
    // Strict Modeで直後に破棄されるEffectからは照会しない。
    queueMicrotask(() => {
      if (!alive) return;
      // 送信中に同じカードを開き直したら、更新前の状態を照会せず結果を待つ。
      const request = cardLike?.forAccount(account);
      const status = request ? request.then((result) => result.liked) : tunes.isLiked(account, id);
      void status.then(
        (result) => {
          if (!alive) return;
          if (result === null) {
            setFailed(true);
            return;
          }
          setLiked(result);
        },
        (error) => {
          if (alive) {
            if (!request) recheckAccount(error);
            setFailed(true);
          }
        },
      );
    });
    return () => {
      alive = false;
    };
  }, [account, id, count, attempt, recheckAccount, cardLike]);
  async function toggle() {
    if (unavailable || submitting.current) return;
    if (!account) {
      if (onDismiss) {
        // ダイアログを閉じてからヘッダーの操作を有効にする。
        flushSync(onDismiss);
      }
      openAccount();
      return;
    }
    setFailed(false);
    if (liked === undefined) {
      setAttempt((value) => value + 1);
      return;
    }
    submitting.current = true;
    setPending(true);
    try {
      const send = () => tunes.setLike(account, { tuneId: id, liked: !liked });
      const result = await (cardLike ? cardLike.submit(account, send) : send());
      if (!result || !isCurrentAccount()) return;
      setLiked(result.liked);
      setTotal(result.likeCount);
      notify(result.liked ? "likedNotice" : "unlikedNotice");
      // 開き直したメニューには別のボタンがある。
      if (button.current) onDismiss?.();
      if (!result.liked) onUnlike?.();
    } catch (error) {
      recheckAccount(error);
      setFailed(true);
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  const label = t(locale, failed && liked === undefined ? "tryAgain" : liked ? "unlike" : "like");
  const formattedTotal = total?.toLocaleString(locale);
  const countLabel =
    formattedTotal !== undefined
      ? t(locale, "likeCount").replace("{count}", formattedTotal)
      : undefined;
  return (
    <>
      <button
        ref={button}
        type="button"
        className={total === undefined ? "row" : "minor heart"}
        aria-label={countLabel}
        aria-pressed={total === undefined ? undefined : !!liked}
        aria-disabled={unavailable || undefined}
        aria-busy={pending || checking || undefined}
        onKeyDown={preventRepeatEnter}
        onClick={toggle}
      >
        <Icon name="heart" />
        {formattedTotal === undefined ? (
          <>
            {label}
            {!user && !loading && !problem && <Icon name="next" size={15} />}
          </>
        ) : (
          formattedTotal
        )}
      </button>
      {failed && <p role="alert">{t(locale, "likeFailed")}</p>}
    </>
  );
}
