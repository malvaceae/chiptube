import { z } from "zod";
import {
  DEFAULT_SMF_LIMITS,
  SmfParseError,
  summarizeSong,
  type MidiSong,
  type MidiSongSummary,
} from "@/lib/midi";

export const ALLOWED_MIDI_CONTENT_TYPES = [
  "audio/midi",
  "audio/x-midi",
  "application/octet-stream",
] as const;

export const TUNE_STATUS_VALUES = ["published", "draft"] as const;
export type TuneStatus = (typeof TUNE_STATUS_VALUES)[number];

export const TUNE_SORT_VALUES = ["latest", "popular"] as const;
export type TuneSort = (typeof TUNE_SORT_VALUES)[number];

export const MAX_TITLE_LENGTH = 100;
export const MAX_DESCRIPTION_LENGTH = 2000;
export const MAX_TAGS_PER_TUNE = 8;
export const MAX_TAG_LENGTH = 32;
export const MAX_COMMENT_LENGTH = 1000;
export const MAX_USERNAME_LENGTH = 30;
export const MAX_DISPLAY_NAME_LENGTH = 60;
export const MAX_BIO_LENGTH = 400;
export const MAX_PAGE_LIMIT = 50;

export function summarizeMidiUpload(song: MidiSong): MidiSongSummary {
  const summary = summarizeSong(song);
  // tunes.duration_msはPostgreSQLの符号付き32ビット整数。
  if (
    !Number.isSafeInteger(summary.durationMs) ||
    summary.durationMs < 0 ||
    summary.durationMs > 0x7fffffff
  ) {
    throw new SmfParseError("DURATION_TOO_LONG", "MIDI duration exceeds the upload limit.");
  }
  return summary;
}

export function normalizeTagSlug(raw: string): string {
  return (
    raw
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "-")
      // 長音記号「ー」(\u30fc) は Unicode Script=Common のため明示的に許可する
      .replace(/[^a-z0-9\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}\u30fc_-]/gu, "")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
  );
}

export function sanitizeUsername(raw: string): string {
  const base = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "")
    .replace(/^[_-]+|[_-]+$/g, "")
    .slice(0, MAX_USERNAME_LENGTH);
  return base.length >= 3 ? base : "composer";
}

export const tagInputSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_TAG_LENGTH)
  .refine((value) => normalizeTagSlug(value).length > 0, "Invalid tag");

export const requestUploadInputSchema = z.object({
  fileSize: z.number().int().min(14).max(DEFAULT_SMF_LIMITS.maxBytes),
  contentType: z.enum(ALLOWED_MIDI_CONTENT_TYPES).default("audio/midi"),
});

export const createTuneInputSchema = z.object({
  uploadId: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_-]{8,64}$/),
  title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
  description: z.string().trim().max(MAX_DESCRIPTION_LENGTH).default(""),
  tags: z.array(tagInputSchema).max(MAX_TAGS_PER_TUNE).default([]),
  status: z.enum(TUNE_STATUS_VALUES).default("published"),
});

export const updateTuneInputSchema = z.object({
  id: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
  description: z.string().trim().max(MAX_DESCRIPTION_LENGTH),
  tags: z.array(tagInputSchema).max(MAX_TAGS_PER_TUNE),
  status: z.enum(TUNE_STATUS_VALUES),
});

export const listTunesInputSchema = z.object({
  sort: z.enum(TUNE_SORT_VALUES).default("latest"),
  query: z.string().trim().max(100).optional(),
  tag: z.string().trim().max(MAX_TAG_LENGTH).optional(),
  limit: z.number().int().min(1).max(MAX_PAGE_LIMIT).default(24),
  offset: z.number().int().min(0).max(10_000).default(0),
});

export const addCommentInputSchema = z.object({
  tuneId: z.string().trim().min(1).max(64),
  body: z.string().trim().min(1).max(MAX_COMMENT_LENGTH),
});

export const updateProfileInputSchema = z.object({
  username: z
    .string()
    .trim()
    .toLowerCase()
    .min(3)
    .max(MAX_USERNAME_LENGTH)
    .regex(/^[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?$/, "Use lowercase letters, numbers, _ or -"),
  displayName: z.string().trim().min(1).max(MAX_DISPLAY_NAME_LENGTH),
  bio: z.string().trim().max(MAX_BIO_LENGTH),
});
