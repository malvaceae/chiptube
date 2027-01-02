import { randomBytes } from "node:crypto";
import { ApiError } from "aws-cdk-blocks";
import type { ZodType } from "zod";
import type { PianoRollNotePreview } from "../lib/midi";
import type { TuneStatus } from "../lib/validation/schemas";

export function generateId(byteLength = 9): string {
  return randomBytes(byteLength).toString("base64url");
}

export function generateTuneId(): string {
  return generateId(8);
}

export function parseOrThrow<T>(schema: ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new ApiError(result.error.issues[0]?.message ?? "Invalid input", 400);
  }
  return result.data;
}

export function toIsoString(value: Date | string | null): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export interface UserProfile {
  deleting?: boolean;
  avatar?: string | null;
  id: string;
  username: string;
  displayName: string;
  bio: string;
  createdAt?: string;
}

export interface TuneAuthor {
  avatar?: string | null;
  id: string;
  username: string;
  displayName: string;
}

export interface TuneTagItem {
  slug: string;
  name: string;
}

export interface PopularTagItem extends TuneTagItem {
  count: number;
}

export interface TuneListItem {
  id: string;
  title: string;
  description: string;
  status: TuneStatus;
  durationMs: number;
  bpm: number;
  playCount: number;
  likeCount: number;
  commentCount: number;
  thumbnail: PianoRollNotePreview[];
  tags: TuneTagItem[];
  author: TuneAuthor;
  publishedAt: string | null;
  createdAt?: string;
}

export interface TuneCommentItem {
  id: string;
  tuneId: string;
  body: string;
  author: TuneAuthor;
  createdAt: string;
}
