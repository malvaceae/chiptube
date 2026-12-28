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
