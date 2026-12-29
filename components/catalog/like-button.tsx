import { useEffect, useState } from "react";
import { tunes } from "cdk-blocks";
import { useCurrentUser } from "@/hooks/use-current-user";
import { useLocale } from "@/hooks/use-preferences";
import { Icon } from "@/components/ui/icon";
import { t } from "@/lib/i18n";

export function LikeButton({
  id,
  initial,
  count,
}: {
  id: string;
  initial?: boolean;
  count?: number;
}) {
  const { user, loading, problem, signIn, recheckAccount } = useCurrentUser();
  const locale = useLocale();
  const [liked, setLiked] = useState(initial);
  const [total, setTotal] = useState(count);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const account = user && !user.deleting ? user.id : null;
  useEffect(() => {
    if (!account || count !== undefined) return;
    let alive = true;
    void tunes.open(id, account).then(
      (detail) => {
        if (!alive) return;
        if (!detail) {
          setFailed(true);
          return;
        }
        setLiked(detail.likedByMe);
      },
      (error) => {
        if (alive) {
          recheckAccount(error);
          setFailed(true);
        }
      },
    );
    return () => {
      alive = false;
    };
  }, [account, id, count, attempt, recheckAccount]);
  async function toggle() {
    if (!account) {
      signIn();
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
      setLiked(result.liked);
      setTotal(result.likeCount);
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
        className={count == null ? "row" : "minor heart"}
        aria-pressed={!!liked}
        aria-label={label}
        title={label}
        disabled={
          loading ||
          !!problem ||
          user?.deleting ||
          pending ||
          (!!account && liked === undefined && !failed)
        }
        onClick={() => void toggle()}
      >
        <Icon name="heart" />
        {total == null ? (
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
