import type { Metadata } from "next";
import { formatBpm, formatDurationMs } from "./format";
import { t, type Locale } from "./i18n";
import { profileHref } from "./profile-path";
import { watchHref } from "./tune-url";

export const siteOrigin = "https://chiptu.be";
export const homeUrl = siteOrigin + "/";
const noIndex = { index: false, follow: false };

const descriptions = {
  home: {
    en: "Play, compose, and share MIDI tunes in the browser with SoundFont playback and Web MIDI Studio.",
    ja: "SoundFontでMIDI作品を聴き、Web MIDI対応のStudioで作曲して共有できます。",
  },
  search: {
    en: "Search published MIDI tunes on ChipTube.",
    ja: "ChipTubeで公開されているMIDI作品を検索できます。",
  },
  resume: {
    en: "Return to the ChipTube feed.",
    ja: "ChipTubeの作品一覧に戻ります。",
  },
  studio: {
    en: "Compose chiptune and MIDI tracks in your browser with SoundFont, PSG waveforms, and Web MIDI API.",
    ja: "SoundFont、PSG波形、Web MIDI APIを使い、ブラウザーでチップチューンやMIDI作品を作曲できます。",
  },
  upload: { en: "Upload a MIDI tune to ChipTube.", ja: "ChipTubeにMIDI作品を投稿できます。" },
  settings: {
    en: "Manage your ChipTube account and tunes.",
    ja: "ChipTubeのアカウントや作品を管理できます。",
  },
  terms: { en: "Read the terms for using ChipTube.", ja: "ChipTubeの利用条件を確認できます。" },
  privacy: {
    en: "Learn how ChipTube handles your data.",
    ja: "ChipTubeでの個人情報の取り扱いを確認できます。",
  },
  missing: { en: t("en", "pageMissing"), ja: t("ja", "pageMissing") },
  draft: { en: "This tune is a draft on ChipTube.", ja: "ChipTubeの下書きです。" },
  error: {
    en: "ChipTube could not load this page.",
    ja: "ChipTubeでページを読み込めませんでした。",
  },
} satisfies Record<string, Record<Locale, string>>;

export type FixedPage = keyof typeof descriptions;
type Copy = { title: string; description: string };

export function fixedCopy(page: FixedPage, locale: Locale, query = ""): Copy {
  const titles: Record<FixedPage, string> = {
    home: "ChipTube",
    search: t(locale, "searchButton") + (query ? ` · ${compact(query, 80)}` : ""),
    resume: locale === "ja" ? "作品一覧" : "Discover",
    studio: locale === "ja" ? "スタジオ" : "Studio",
    upload: t(locale, "uploadMidiCta"),
    settings: t(locale, "navSettings"),
    terms: t(locale, "terms"),
    privacy: t(locale, "privacy"),
    missing: locale === "ja" ? "ページを表示できません" : "Page unavailable",
    draft: locale === "ja" ? "下書き" : "Draft",
    error: t(locale, "errorHeading"),
  };
  return {
    title: page === "home" ? titles.home : chipTubeTitle(titles[page]),
    description: descriptions[page][locale],
  };
}

function chipTubeTitle(title: string) {
  return title + " | ChipTube";
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function compact(text: string, limit: number) {
  const normalized = text.replace(/\s+/gu, " ").trim();
  if (normalized.length <= limit) return normalized;
  let end = 0;
  for (const { index, segment } of segmenter.segment(normalized)) {
    if (index + segment.length >= limit) break;
    end = index + segment.length;
  }
  return normalized.slice(0, end).trimEnd() + "…";
}

function publicMetadata(
  copy: Copy,
  url: string,
  type: "website" | "music.song",
  preview: boolean,
  image = {
    url: siteOrigin + "/og",
    alt: "ChipTube — Make MIDI music in your browser.",
  },
): Metadata {
  if (preview) return genericMetadata(copy, false);
  const images = [{ ...image, width: 1200, height: 630, type: "image/png" }];
  return {
    ...copy,
    alternates: { canonical: url },
    openGraph: { ...copy, type, url, siteName: "ChipTube", images },
    twitter: { ...copy, card: "summary_large_image", images },
  };
}

function genericMetadata(copy: Copy, indexable: boolean): Metadata {
  return {
    ...copy,
    robots: indexable ? null : noIndex,
    alternates: null,
    openGraph: null,
    twitter: null,
  };
}

type Query = Record<string, string | string[] | undefined>;

export function feedMetadataState(params: Query) {
  const query = (Array.isArray(params.q) ? params.q[0] : params.q)?.trim() ?? "";
  if (params.resume === "feed") return { page: "resume", query: "" } as const;
  return { page: query ? "search" : "home", query } as const;
}

export function fixedMetadata(
  page: FixedPage,
  locale: Locale,
  preview: boolean,
  query = "",
  project = false,
): Metadata {
  const copy = fixedCopy(page, locale, query);
  if (page === "home") return publicMetadata(copy, homeUrl, "website", preview);
  if (page === "studio" && !project)
    return publicMetadata(copy, siteOrigin + "/studio", "website", preview);
  return genericMetadata(copy, !preview && (page === "terms" || page === "privacy"));
}

type ProfileCopyFields = { displayName: string; username: string; bio: string };
export function profileCopy(profile: ProfileCopyFields, locale: Locale): Copy {
  const fallback =
    locale === "ja"
      ? `${profile.displayName}さんがChipTubeで公開しているMIDI作品です。`
      : `Published MIDI tunes by ${profile.displayName} on ChipTube.`;
  return {
    title: chipTubeTitle(`${profile.displayName} (@${profile.username})`),
    description: compact(profile.bio, 160) || fallback,
  };
}

export function profileMetadata(profile: ProfileCopyFields, locale: Locale, preview: boolean) {
  return publicMetadata(
    profileCopy(profile, locale),
    siteOrigin + profileHref(profile.username),
    "website",
    preview,
  );
}

type TuneCopyFields = {
  id: string;
  title: string;
  author: { displayName: string };
  bpm: number;
  durationMs: number;
  description: string;
};
export function tuneMetadata(tune: TuneCopyFields, preview: boolean) {
  const summary = `${tune.author.displayName} · ${formatBpm(tune.bpm)} BPM · ${formatDurationMs(tune.durationMs)}`;
  const detail = compact(tune.description, Math.max(0, 157 - summary.length));
  const description = detail ? summary + " — " + detail : summary;
  const path = watchHref(tune.id);
  return publicMetadata(
    { title: chipTubeTitle(tune.title), description },
    siteOrigin + path,
    "music.song",
    preview,
    { url: siteOrigin + "/og" + path, alt: `${tune.title} — ${summary}` },
  );
}

export function scriptJson(value: object) {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

export const websiteJsonLd = scriptJson({
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: "ChipTube",
  url: homeUrl,
});
