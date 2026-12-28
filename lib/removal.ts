export async function finishRemoval(step: () => Promise<{ complete: boolean }>) {
  // 大量削除はサーバーの実行時間に合わせて分割する。中断後も設定画面から再開できる。
  for (let i = 0; i < 8; i++) {
    if ((await step()).complete) return true;
  }
  return false;
}
