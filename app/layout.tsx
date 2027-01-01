import type { Metadata, Viewport } from "next";
import { IBM_Plex_Sans_JP, Inter, JetBrains_Mono } from "next/font/google";
import { AppProviders } from "@/components/shell/current-user";
import { fixedCopy } from "@/lib/page-metadata";
import { initialDisplay } from "./initial-display";
import { MiniPlayerProvider } from "@/components/playback/mini-player";
import { PlaybackProvider } from "@/components/playback/provider";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "fallback",
});

// 日本語フォントは分割チャンク数が多いため、本文・見出しの2ウェイトに絞る
const ibmPlexSansJp = IBM_Plex_Sans_JP({
  subsets: ["latin"],
  weight: ["400", "600"],
  variable: "--font-ibm-plex-sans-jp",
  display: "fallback",
});

const jetBrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  // 自動補正されたArialでは時刻とロゴの幅が等幅フォントの想定を超える。
  adjustFontFallback: false,
  display: "fallback",
});

export async function generateMetadata(): Promise<Metadata> {
  return fixedCopy("missing", (await initialDisplay()).locale);
}

export async function generateViewport(): Promise<Viewport> {
  const { color } = await initialDisplay();
  return {
    width: "device-width",
    initialScale: 1,
    viewportFit: "cover",
    themeColor: color === "light" ? "#F5F5F0" : "#0B0D12",
  };
}
export default async function RootLayout({ children, modal }: LayoutProps<"/">) {
  const initial = await initialDisplay();
  return (
    <html
      lang={initial.locale}
      data-theme={initial.color}
      className={[inter.variable, ibmPlexSansJp.variable, jetBrainsMono.variable].join(" ")}
    >
      <body>
        <AppProviders initial={initial}>
          <PlaybackProvider>
            <MiniPlayerProvider>
              <div id="app">
                {children}
                {modal}
              </div>
            </MiniPlayerProvider>
          </PlaybackProvider>
        </AppProviders>
      </body>
    </html>
  );
}
