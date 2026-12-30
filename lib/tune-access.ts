import type { Page, TuneCommentItem, TuneListItem } from "cdk-blocks";

export async function loadTuneSections(
  comments: Promise<Page<TuneCommentItem>>,
  related: Promise<TuneListItem[]>,
) {
  const [thread, suggestions] = await Promise.allSettled([comments, related]);
  return {
    comments: thread.status === "fulfilled" ? thread.value : ("failed" as const),
    related: suggestions.status === "fulfilled" ? suggestions.value : null,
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
