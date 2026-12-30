import type { Page } from "cdk-blocks";

export type InitialPage<T> = Page<T> | { failed: true };
export type LoadedPage<T> = Page<T> & { posted?: T[] };

export function singlePage<T>(items: T[]): Page<T> {
  return { items, next: null, total: items.length };
}

export function mergePage<T extends { id: string }>(
  previous: LoadedPage<T> | null,
  incoming: Page<T>,
): LoadedPage<T> {
  if (!previous) return incoming;
  const seen = new Set(previous.items.map((item) => item.id));
  const items = [...previous.items, ...incoming.items.filter((item) => !seen.has(item.id))];
  // 未取得の区間より後に自分が投稿したコメントは、サーバーの順序が分かるまで末尾に置く。
  const posted = incoming.next
    ? previous.posted?.filter((item) => !incoming.items.some((row) => row.id === item.id))
    : undefined;
  return { ...incoming, items, posted };
}

export function appendPost<T extends { id: string }>(page: LoadedPage<T>, item: T) {
  if (
    page.items.some((row) => row.id === item.id) ||
    page.posted?.some((row) => row.id === item.id)
  )
    return page;
  const total = page.total === null ? null : page.total + 1;
  return page.next
    ? { ...page, total, posted: [...(page.posted ?? []), item] }
    : { ...page, total, items: [...page.items, item] };
}
