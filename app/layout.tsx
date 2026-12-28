import type { Metadata, Viewport } from "next";
import { IBM_Plex_Sans_JP, Inter, JetBrains_Mono, Silkscreen } from "next/font/google";
import { CurrentUserProvider } from "@/components/use-auth";
import { AppShell } from "@/components/app-shell";
import { MiniPlayerProvider } from "@/components/mini-player";
import { PlaybackProvider } from "@/components/playback-provider";
import { SiteHeader } from "@/components/site-header";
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
  display: "fallback",
});

const silkscreen = Silkscreen({
  subsets: ["latin"],
  weight: ["400", "700"],
  variable: "--font-silkscreen",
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

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0B0D12",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={`${inter.variable} ${ibmPlexSansJp.variable} ${jetBrainsMono.variable} ${silkscreen.variable}`}
    >
      <body className="flex min-h-dvh flex-col bg-canvas text-text">
        <CurrentUserProvider>
          <PlaybackProvider>
            <MiniPlayerProvider>
              <SiteHeader />
              <AppShell>{children}</AppShell>
            </MiniPlayerProvider>
          </PlaybackProvider>
        </CurrentUserProvider>
      </body>
    </html>
  );
}
