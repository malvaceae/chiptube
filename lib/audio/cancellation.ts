// 中断に対応しないAPIでも、呼び出し側は取り消した時点で待機を終える。
export async function waitFor<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort: (() => void) | undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      abort = () => reject(signal.reason);
      task.then(resolve, reject);
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
    });
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
  }
}
