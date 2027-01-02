const scheme = /https?:\/\//gi;
const urlChar = /[!#-;=?-[\]_a-z~]/i;
const punctuation = /[!'(,.:;?[]/;

export function findLinks(text: string) {
  const links: { start: number; url: string }[] = [];
  scheme.lastIndex = 0;
  for (let match = scheme.exec(text); match; match = scheme.exec(text)) {
    const start = match.index;
    let end = scheme.lastIndex;
    let round = 0;
    let square = 0;
    // 対応しない閉じ括弧はURLを囲む側の記号として扱う。
    for (; end < text.length && urlChar.test(text[end]); end++) {
      const char = text[end];
      if (char === "(") round++;
      else if (char === "[") square++;
      else if (char === ")" && !round--) break;
      else if (char === "]" && !square--) break;
    }
    scheme.lastIndex = end;
    while (punctuation.test(text[end - 1])) end--;
    const url = text.slice(start, end);
    if (/^https?:\/\/[^/?#]/i.test(url) && URL.canParse(url)) links.push({ start, url });
  }
  return links;
}
