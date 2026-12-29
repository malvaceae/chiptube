import type { Metadata, Viewport } from "next";
import { IBM_Plex_Sans_JP, Inter, JetBrains_Mono } from "next/font/google";
import { AppProviders } from "@/components/shell/current-user";
import { cookies } from "next/headers";
import { DISPLAY_COOKIE, preferences } from "@/components/shell/preferences";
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

export const metadata: Metadata = {
  title: {
    default: "ChipTube",
    template: "%s | ChipTube",
  },
  description:
    "Play, compose, and share MIDI tunes in the browser with SoundFont playback and Web MIDI Studio.",
};

async function initialDisplay() {
  const hint = (await cookies()).get(DISPLAY_COOKIE)?.value;
  const [language, mode, resolved] = hint?.split(".") ?? [];
  const { locale, theme } = preferences(language, mode);
  const color = theme === "system" ? (resolved === "light" ? "light" : "dark") : theme;
  return { locale, theme, color } as const;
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
