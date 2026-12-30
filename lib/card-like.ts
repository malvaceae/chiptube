import type { tunes } from "cdk-blocks";

type LikeResult = ReturnType<typeof tunes.setLike>;

export class CardLike {
  private pending: { account: string; result: LikeResult } | null = null;

  forAccount(account: string) {
    return this.pending?.account === account ? this.pending.result : null;
  }

  async submit(account: string, send: () => LikeResult) {
    if (this.forAccount(account)) return null;
    const result = send();
    this.pending = { account, result };
    try {
      return await result;
    } finally {
      if (this.pending?.result === result) this.pending = null;
    }
  }
}
