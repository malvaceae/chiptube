import { readFile } from "node:fs/promises";
import { join } from "node:path";

// next/ogは不足した字形を外部に要求する。同梱TTFのUnicode文字表 (format 12) だけを許可する。
function supportedCharacters(data: Buffer) {
  const tables = data.readUInt16BE(4);
  for (let table = 12; table < 12 + 16 * tables; table += 16) {
    if (data.toString("ascii", table, table + 4) !== "cmap") continue;
    const cmap = data.readUInt32BE(table + 8);
    const count = data.readUInt16BE(cmap + 2);
    for (let i = 0; i < count; i++) {
      const record = cmap + 4 + i * 8;
      if (data.readUInt32BE(record) !== 0x0003000a) continue;
      const start = cmap + data.readUInt32BE(record + 4);
      if (data.readUInt16BE(start) !== 12) break;
      const ranges = data.readUInt32BE(start + 12);
      const supported = new Uint8Array(0x110000);
      for (let j = 0; j < ranges; j++) {
        const offset = start + 16 + j * 12;
        const first = data.readUInt32BE(offset);
        const last = data.readUInt32BE(offset + 4);
        const glyph = data.readUInt32BE(offset + 8);
        supported.fill(1, glyph ? first : first + 1, last + 1);
      }
      return supported;
    }
  }
  throw new Error("Missing Unicode font table");
}

const segmenter = new Intl.Segmenter("ja");
const invisible = /[\p{Default_Ignorable_Code_Point}\p{Cc}]/gu;

async function loadFont() {
  const data = await readFile(join(process.cwd(), "assets/og/NotoSansJP-Thin.ttf"));
  const supported = supportedCharacters(data);
  return {
    fonts: [{ name: "Noto Sans JP", data }],
    text(value: string) {
      const normalized = value.normalize("NFC").replace(/\s+/gu, " ").trim();
      let result = "";
      let drawn = 0;
      let replaced = 0;
      for (const { segment } of segmenter.segment(normalized)) {
        const visible = segment.replace(invisible, "");
        if (!visible) continue;
        if (visible === " ") {
          result += visible;
        } else if (
          !/\p{Extended_Pictographic}.*\u200d.*\p{Extended_Pictographic}/u.test(segment) &&
          Array.from(visible).every((character) => supported[character.codePointAt(0) ?? 0])
        ) {
          result += visible;
          drawn++;
        } else {
          result += "♪";
          replaced++;
        }
      }
      return { value: result.trim().replace(/ +/g, " "), drawn, replaced };
    },
  };
}

let font: ReturnType<typeof loadFont> | undefined;
export function cardFont() {
  return (font ??= loadFont().catch((error) => {
    font = undefined;
    throw error;
  }));
}
