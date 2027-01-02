// 1語ごとにSQLの条件が増えるため上限を設ける。
export const MAX_RELATED_WORDS = 16;

const STOP_WORDS = new Set(
  (
    "the and for with from this that these those are was were been have has had not but you your " +
    "our their its his her she they them him all any can will just into over out off than then " +
    "too very more most some such other only own same also about after before here there when " +
    "where what which who why how one two new use used using made make please thanks " +
    "midi music song songs tune tunes track tracks version original file " +
    "音楽 楽曲 作品 作成 制作 投稿 自分 今回 使用 利用 オリジナル バージョン ファイル データ " +
    "という ような ように これは それは ください ました ません でした ですが ますが します " +
    "しました している ところ ときに として について による だけど けれど なので だから そして"
  ).split(" "),
);

const segmenter = new Intl.Segmenter("ja", { granularity: "word" });

export interface RelatedWord {
  word: string;
  /** 英数字の語は、別の語の一部に一致させない。 */
  latin: boolean;
}

export function relatedWords(...texts: string[]): RelatedWord[] {
  const words = new Map<string, RelatedWord>();
  for (const text of texts) {
    const plain = text
      .normalize("NFKC")
      .toLowerCase()
      .replace(/https?:\/\/[!-~]+/g, " ");
    for (const { segment, isWordLike } of segmenter.segment(plain)) {
      if (!isWordLike || STOP_WORDS.has(segment)) continue;
      const latin = /^[\p{Script=Latin}\p{Nd}]+$/u.test(segment);
      if (latin) {
        if (segment.length < 3 || /^\p{Nd}+$/u.test(segment)) continue;
      } else if (/^[\p{Script=Hiragana}ー]+$/u.test(segment)) {
        // 短いひらがなの語は助詞や活用語尾がほとんどを占める。
        if (segment.length < 3) continue;
      } else if (
        segment.length < 2 ||
        !/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々]+$/u.test(segment)
      ) {
        continue;
      }
      // 英語の複数形は単数形にそろえ、照合側で語尾を許す。
      const word =
        latin && /[^s]s$/.test(segment) && segment.length > 3 ? segment.slice(0, -1) : segment;
      if (STOP_WORDS.has(word)) continue;
      words.set(word, { word, latin });
      if (words.size === MAX_RELATED_WORDS) return [...words.values()];
    }
  }
  return [...words.values()];
}
