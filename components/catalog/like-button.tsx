import { openAccount } from "@/components/shell/account-menu";
import { use, useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { tunes } from "cdk-blocks";
import { useCurrentUser } from "@/hooks/use-current-user";
import { useLocale } from "@/hooks/use-preferences";
import { Notify } from "@/components/ui/notifications";
import { Icon } from "@/components/ui/icon";
import { t } from "@/lib/i18n";

export function LikeButton({
  id,
  initial,
  count,
  onDismiss,
  onUnlike,
}: {
  id: string;
  initial?: boolean;
  count?: number;
  onDismiss?: () => void;
  onUnlike?: () => void;
}) {
  const { user, loading, problem, recheckAccount, isCurrentAccount } = useCurrentUser();
  const locale = useLocale();
  const notify = use(Notify);
  const [liked, setLiked] = useState(initial);
  const [total, setTotal] = useState(count);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const account = user && !user.deleting ? user.id : null;
  useEffect(() => {
    if (!account || count !== undefined) return;
    let alive = true;
    // Strict Modeで直後に破棄されるEffectからは照会しない。
    queueMicrotask(() => {
      if (!alive) return;
      void tunes.isLiked(account, id).then(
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
            recheckAccount(error);
            setFailed(true);
          }
        },
      );
    });
    return () => {
      alive = false;
    };
  }, [account, id, count, attempt, recheckAccount]);
  async function toggle() {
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
    setPending(true);
    try {
      const result = await tunes.setLike(account, { tuneId: id, liked: !liked });
      if (!isCurrentAccount()) return;
      setLiked(result.liked);
      setTotal(result.likeCount);
      notify(result.liked ? "likedNotice" : "unlikedNotice");
      onDismiss?.();
      if (!result.liked) onUnlike?.();
    } catch (error) {
      recheckAccount(error);
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  const label = t(locale, failed && liked === undefined ? "tryAgain" : liked ? "unlike" : "like");
  return (
    <>
      <button
        type="button"
        className={total === undefined ? "row" : "minor heart"}
        aria-label={label}
        title={label}
        aria-pressed={!!liked}
        disabled={
          loading ||
          !!problem ||
          user?.deleting ||
          pending ||
          (!!account && liked === undefined && !failed)
        }
        onClick={toggle}
      >
        <Icon name="heart" />
        {total === undefined ? (
          <>
            {label}
            <Icon name="next" size={15} />
          </>
        ) : (
          total.toLocaleString(locale)
        )}
      </button>
      {failed && <p role="alert">{t(locale, "likeFailed")}</p>}
    </>
  );
}
