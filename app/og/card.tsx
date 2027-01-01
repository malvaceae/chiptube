import { ImageResponse } from "next/og";
import { cardFont } from "./font";

type Copy = { title: string; subtitle: string; left: string; right: string };

const common = {
  title: "Play. Compose. Share.",
  subtitle: "Make MIDI music in your browser.",
  left: "SoundFont",
  right: "Web MIDI",
};

const ink = "#F1F5F9";
const muted = "#9CAAC0";
const cyan = "#22D3EE";

function card(copy: Copy) {
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        padding: "60px 72px",
        backgroundColor: "#0B0D12",
        color: ink,
        backgroundImage: "radial-gradient(ellipse at right top, #1B202E, #0B0D12 75%)",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 18,
          fontSize: 54,
          letterSpacing: -1,
          WebkitTextStroke: "3.5px " + ink,
        }}
      >
        <svg width="80" height="80" viewBox="0 0 32 32">
          <rect x="1" y="1" width="30" height="30" fill="#131620" rx="5" stroke="#303749" />
          <path fill="#22D3EE" d="M5 13h6v12H5zM13 21h6v4h-6z" />
          <path fill="#F59E0B" d="M13 6h6v13h-6z" />
          <path fill="#FB7185" d="M21 9h6v16h-6z" />
        </svg>
        ChipTube
      </div>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          flex: 1,
          justifyContent: "center",
          gap: 18,
        }}
      >
        <div
          style={{
            display: "block",
            fontSize: 80,
            lineHeight: 1.36,
            lineClamp: 2,
            wordBreak: "break-word",
            // Satoriの行末の省略記号と線幅が右余白にはみ出さないようにする。
            paddingRight: 80,
            WebkitTextStroke: "4.5px " + ink,
          }}
        >
          {copy.title}
        </div>
        <div
          style={{
            display: "block",
            fontSize: 46,
            lineHeight: 1.4,
            color: muted,
            wordBreak: "break-all",
            lineClamp: 1,
            paddingRight: 46,
            ...(copy.subtitle ? {} : { minHeight: 64.4 }),
            WebkitTextStroke: "1.6px " + muted,
          }}
        >
          {copy.subtitle}
        </div>
      </div>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 28,
          fontSize: 40,
          WebkitTextStroke: "1.8px " + ink,
        }}
      >
        <span style={{ color: cyan, WebkitTextStroke: "1.8px " + cyan }}>{copy.left}</span>
        <div style={{ width: 2, height: 36, backgroundColor: "#303749" }} />
        {copy.right}
        <svg width="386" height="68" viewBox="0 0 386 68" style={{ marginLeft: "auto" }}>
          <path
            fill="#22D3EE"
            d="M0 40h68v12H0zM80 20h40v12H80zM132 0h90v12h-90zM234 20h52v12h-52zM298 0h88v12h-88z"
          />
          <path fill="#F59E0B" d="M80 56h108v12H80zM200 40h48v12h-48zM298 20h52v12h-52z" />
          <path fill="#FB7185" d="M260 56h66v12h-66zM338 40h48v12h-48z" />
        </svg>
      </div>
    </div>
  );
}

const headers = { "Cache-Control": "private, no-store", "Content-Type": "image/png" };

async function draw(copy: Copy) {
  const { fonts } = await cardFont();
  const image = new ImageResponse(card(copy), { width: 1200, height: 630, fonts });
  // 描画はストリームの読み出し中にも失敗するため、応答を送る前に完了させる。
  const bytes = await image.arrayBuffer();
  if (!image.ok || bytes.byteLength === 0) throw new Error("Empty image");
  return bytes;
}

export async function renderCard(copy: Copy) {
  const { text } = await cardFont();
  const title = text(copy.title);
  if (!title.drawn || title.replaced > title.drawn) return commonCard();
  const author = text(copy.subtitle);
  const image = await draw({
    ...copy,
    title: title.value,
    subtitle: author.replaced ? "" : author.value,
  });
  return new Response(image, { headers });
}

// 不正なIDのリクエストでも毎回描画しないよう、共通画像だけを5分間再利用する。
let cached: { expires: number; bytes: Promise<ArrayBuffer> } | undefined;

export async function commonCard() {
  const now = Date.now();
  if (!cached || now >= cached.expires) {
    cached = { expires: now + 300_000, bytes: draw(common) };
  }
  const current = cached;
  try {
    return new Response(await current.bytes, { headers });
  } catch {
    if (current === cached) cached = undefined;
    console.error("ChipTube shared image unavailable");
    return new Response(null, { status: 503, headers: { "Cache-Control": "private, no-store" } });
  }
}
