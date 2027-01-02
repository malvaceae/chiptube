import { useMemo, type ReactNode } from "react";
import { findLinks } from "@/lib/linked-text";

interface LinkedTextProps {
  text: string;
  start?: number;
  end?: number;
}

// ページ分割で途切れたURLも全体を指すように、全文から検出して表示範囲を切り出す。
export function LinkedText({ text, start = 0, end = text.length }: LinkedTextProps) {
  const links = useMemo(() => findLinks(text), [text]);
  const nodes: ReactNode[] = [];
  let shown = start;
  for (const { start: from, url, href } of links) {
    const to = from + url.length;
    if (to <= start || from >= end) continue;
    const head = Math.max(from, start);
    nodes.push(
      text.slice(shown, head),
      <a key={from} className="textLink" href={href} rel="ugc nofollow noopener" target="_blank">
        {text.slice(head, Math.min(to, end))}
      </a>,
    );
    shown = Math.min(to, end);
  }
  nodes.push(text.slice(shown, end));
  return nodes;
}
