import { z } from "zod";
import {
  DEFAULT_SMF_LIMITS,
  SmfParseError,
  summarizeSong,
  type MidiSong,
  type MidiSongSummary,
} from "@/lib/midi";

export const MIDI_CONTENT_TYPE = "audio/midi";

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

export const MAX_QUERY_LENGTH = 100;
export const idSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9_-]+$/);
export const profileLookupSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(MAX_USERNAME_LENGTH)
  .regex(/^[a-z0-9_-]+$/);
export const relatedLimitSchema = z.number().int().min(1).max(20);
export const popularLimitSchema = z.number().int().min(1).max(24);
export const commentLimitSchema = z.number().int().min(1).max(100);

function textField(maximum: number) {
  return z
    .string()
    .trim()
    .refine((value) => !value.includes("\0") && value.isWellFormed(), "Invalid text")
    .superRefine((value, ctx) => {
      // Zodのmaxはコードポイントを数えるため、HTMLのmaxlengthと同じUTF-16コード単位で検証する。
      if (value.length > maximum) {
        ctx.addIssue({ code: "too_big", origin: "string", maximum, inclusive: true });
      }
    });
}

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

export function limitTitle(title: string) {
  if (title.length <= MAX_TITLE_LENGTH) return title;
  for (const { index, segment } of new Intl.Segmenter().segment(title)) {
    if (index + segment.length > MAX_TITLE_LENGTH) return title.slice(0, index);
  }
  return title;
}

export function normalizeTagSlug(raw: string): string {
  return (
    raw
      .normalize("NFKC")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "-")
      .replace(/[^\p{L}\p{M}\p{N}_+#♯♭-]/gu, "")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
      // 記号を除いた後に隣り合った文字と結合記号も、再検索でキーが変わらないよう合成する。
      .normalize("NFC")
  );
}

export function tagSlugs(tags: readonly string[]): string[] {
  return [...new Set(tags.map(normalizeTagSlug))];
}

export const tagInputSchema = textField(MAX_TAG_LENGTH)
  .min(1)
  .refine((value) => {
    const slug = normalizeTagSlug(value);
    return slug.length > 0 && slug.length <= MAX_TAG_LENGTH && !/[,、]/.test(value);
  }, "Invalid tag");

export function splitTags(raw: string) {
  return raw
    .split(/[,、]/)
    .map((value) => value.trim())
    .filter(Boolean);
}

export const requestUploadInputSchema = z.strictObject({
  fileSize: z.number().int().min(14).max(DEFAULT_SMF_LIMITS.maxBytes),
});

export const UPLOAD_ID_PATTERN = /^[a-zA-Z0-9_-]{8,64}$/;

const titleSchema = textField(MAX_TITLE_LENGTH).min(1);
const descriptionSchema = textField(MAX_DESCRIPTION_LENGTH);

export const createTuneInputSchema = z.object({
  uploadId: z.string().trim().regex(UPLOAD_ID_PATTERN),
  title: titleSchema,
  description: descriptionSchema.default(""),
  tags: z.array(tagInputSchema).max(MAX_TAGS_PER_TUNE).default([]),
  status: z.enum(TUNE_STATUS_VALUES),
});

export type CreateTuneInput = z.input<typeof createTuneInputSchema>;
export const publishFields = createTuneInputSchema.omit({ uploadId: true });

export const updateTuneInputSchema = z
  .strictObject({
    id: idSchema,
    title: titleSchema.optional(),
    description: descriptionSchema.optional(),
    tags: z.array(tagInputSchema).max(MAX_TAGS_PER_TUNE).optional(),
    status: z.enum(TUNE_STATUS_VALUES).optional(),
  })
  .refine(
    ({ title, description, tags, status }) =>
      title !== undefined ||
      description !== undefined ||
      tags !== undefined ||
      status !== undefined,
    "No tune changes",
  );
export type UpdateTuneInput = z.infer<typeof updateTuneInputSchema>;

const timeCursorSchema = z.strictObject({
  id: idSchema,
  at: z.iso
    .datetime({ offset: true })
    .max(32)
    .refine(
      (value) =>
        !value.startsWith("0000") &&
        !/[+-](?:1[6-9]|2\d):\d\d$/.test(value) &&
        Number.isFinite(Date.parse(value)),
    ),
});
export const cursorSchema = z.union([
  timeCursorSchema,
  timeCursorSchema.extend({ likes: z.number().int().nonnegative() }),
]);
export type PageCursor = z.infer<typeof cursorSchema>;
export const relatedCursorSchema = timeCursorSchema.extend({
  tier: z.number().int().min(0).max(2),
  rank: z.number().int().nonnegative(),
});
export type RelatedCursor = z.infer<typeof relatedCursorSchema>;
export const pageSchema = z.strictObject({
  cursor: cursorSchema.optional(),
  limit: z.number().int().min(1).max(MAX_PAGE_LIMIT).default(MAX_PAGE_LIMIT),
});
export type PageInput = z.output<typeof pageSchema>;
export type PageRequest = z.input<typeof pageSchema>;
export const commentPageSchema = pageSchema.extend({ limit: commentLimitSchema.default(50) });
export const searchQuerySchema = textField(MAX_QUERY_LENGTH);
export const listTunesInputSchema = pageSchema.extend({
  sort: z.enum(TUNE_SORT_VALUES).default("latest"),
  query: searchQuerySchema.optional(),
  tags: z.array(tagInputSchema).optional(),
  limit: z.number().int().min(1).max(MAX_PAGE_LIMIT).default(24),
});
export type ListTunesRequest = z.input<typeof listTunesInputSchema>;
export type ListTunesInput = z.output<typeof listTunesInputSchema>;

export const likeInputSchema = z.object({ tuneId: idSchema, liked: z.boolean() });
export const addCommentInputSchema = z.object({
  requestId: idSchema.min(8),
  tuneId: idSchema,
  body: textField(MAX_COMMENT_LENGTH).min(1),
});

export const updateProfileInputSchema = z.object({
  username: z
    .string()
    .trim()
    .toLowerCase()
    .min(3)
    .max(MAX_USERNAME_LENGTH)
    .regex(/^[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?$/, "Use lowercase letters, numbers, _ or -"),
  displayName: textField(MAX_DISPLAY_NAME_LENGTH).min(1),
  bio: textField(MAX_BIO_LENGTH),
});

export const AVATAR_SIZE = 80;
export const avatarPixelsSchema = z.strictObject({
  format: z.literal("rgba8"),
  pixels: z
    .string()
    .length(4 * Math.ceil((AVATAR_SIZE ** 2 * 4) / 3))
    .pipe(z.base64()),
});

export const profileChangesSchema = updateProfileInputSchema
  .extend({ avatar: avatarPixelsSchema.nullable() })
  .partial()
  .strict()
  .refine(
    (input) =>
      input.avatar !== undefined ||
      input.username !== undefined ||
      input.displayName !== undefined ||
      input.bio !== undefined,
    "No profile changes",
  );
export type ProfileChanges = z.infer<typeof profileChangesSchema>;
