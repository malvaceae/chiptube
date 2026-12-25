import type { Metadata, Viewport } from "next";
import { IBM_Plex_Sans_JP, Inter, JetBrains_Mono, Silkscreen } from "next/font/google";
import { AppShell } from "@/components/app-shell";
import { MiniPlayerProvider } from "@/components/mini-player";
import { SiteHeader } from "@/components/site-header";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const ibmPlexSansJp = IBM_Plex_Sans_JP({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-ibm-plex-sans-jp",
  display: "swap",
});

const jetBrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

const silkscreen = Silkscreen({
  subsets: ["latin"],
  weight: ["400", "700"],
  variable: "--font-silkscreen",
  display: "swap",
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
        <MiniPlayerProvider>
          <SiteHeader />
          <AppShell>{children}</AppShell>
        </MiniPlayerProvider>
      </body>
    </html>
  );
}
