const scheme = /https?:\/\//gi;
const stop = /[\s"<>\\^`{|}。、｡､！？＂＇＜＞\p{Cc}\p{Bidi_Control}\u200B]/u;
const pairs = new Map(
  [
    "()",
    "[]",
    "（）",
    "［］",
    "｛｝",
    "「」",
    "｢｣",
    "『』",
    "【】",
    "〈〉",
    "《》",
    "〔〕",
    "“”",
  ].map(([open, close]) => [open, close]),
);
const closers = new Set(pairs.values());
const trailing = /[!'(,.:;?[，．：；…‥・（［｛「｢『【〈《〔“]/;
// ASCIIと非ASCIIが混ざるTLDやポート番号は実在しないため、直後に続く本文とみなす。
const hostBeforeProse = /(?:\.[a-z0-9-]+|:\d+)(?=[^\p{ASCII}][^.:@]*$)/iu;

// 開きのない閉じ括弧は、URLを囲む側の記号として扱う。
function scan(text: string, from: number, until: RegExp | null, quote: string) {
  const open: string[] = [];
  let end = from;
  for (; end < text.length; end++) {
    const char = text[end];
    if (stop.test(char) || char === quote || until?.test(char)) break;
    const close = pairs.get(char);
    if (close) {
      if (until && char !== "[") break;
      open.push(close);
    } else if (closers.has(char) && open.pop() !== char) break;
  }
  return end;
}

export function findLinks(text: string) {
  const links: { start: number; url: string; href: string }[] = [];
  scheme.lastIndex = 0;
  for (let match = scheme.exec(text); match; match = scheme.exec(text)) {
    const start = match.index;
    const host = scheme.lastIndex;
    const quote = text[start - 1] === "'" ? "'" : text[start - 1] === "‘" ? "’" : "";
    let end = scan(text, host, /[/?#]/, quote);
    const prose = hostBeforeProse.exec(text.slice(host, end));
    if (prose) end = host + prose.index + prose[0].length;
    else if (/[/?#]/.test(text[end] ?? "")) end = scan(text, end, null, quote);
    scheme.lastIndex = end;
    while (trailing.test(text[end - 1])) end--;
    const url = text.slice(start, end);
    if (/^https?:\/\/[^/?#]/i.test(url) && URL.canParse(url))
      links.push({ start, url, href: new URL(url).href });
  }
  return links;
}
