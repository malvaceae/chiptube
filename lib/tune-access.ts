import type { Page, TuneCommentItem, TuneListItem } from "cdk-blocks";
import { singlePage } from "./pages";

export async function loadTuneSections(
  comments: Promise<Page<TuneCommentItem>>,
  related: Promise<TuneListItem[]>,
) {
  const [thread, suggestions] = await Promise.allSettled([comments, related]);
  // API側で記録される処理例外と分け、fetchの通信失敗だけを詳細なしで記録する。
  if (
    [thread, suggestions].some(
      (result) => result.status === "rejected" && result.reason instanceof TypeError,
    )
  )
    console.warn("Failed to fetch tune sections.");
  // 連続して失敗しても、前回の再試行で得た一覧を引き継がないよう取得ごとに区別する。
  const failure = { failed: true } as const;
  return {
    comments: thread.status === "fulfilled" ? thread.value : failure,
    related: suggestions.status === "fulfilled" ? singlePage(suggestions.value) : failure,
  };
}

// 読み取りAPIの409は別アカウントへの切り替わりを示す。通信失敗・サーバー障害は再試行できるよう区別する。
export function handleTuneAccessError(error: unknown): null {
  if (
    error &&
    typeof error === "object" &&
    "status" in error &&
    (error.status === 401 || error.status === 403 || error.status === 409)
  )
    return null;
  throw error;
}
