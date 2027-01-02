import { crc32, deflateSync } from "node:zlib";
import { ApiError } from "aws-cdk-blocks";
import { AVATAR_SIZE, type ProfileChanges } from "../lib/validation/schemas";
import { generateId } from "./api";
import type { AppDatabase } from "./db";
import { checkAvatarKey, collectFiles, reserveFile, type MediaFiles } from "./files";

function chunk(type: string, data: Buffer) {
  const bytes = Buffer.alloc(12 + data.length);
  bytes.writeUInt32BE(data.length);
  bytes.write(type, 4, "ascii");
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

function avatarPng(input: NonNullable<ProfileChanges["avatar"]>) {
  const stride = AVATAR_SIZE * 4;
  const pixels = Buffer.from(input.pixels, "base64");
  if (pixels.length !== stride * AVATAR_SIZE || pixels.toString("base64") !== input.pixels)
    throw new ApiError("Invalid avatar", 400);

  // PNGの各走査行の先頭にフィルターなしを示す0を置く。元ファイルのメタデータは受け取らない。
  const rows = Buffer.alloc((stride + 1) * AVATAR_SIZE);
  for (let y = 0; y < AVATAR_SIZE; y++)
    pixels.copy(rows, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(AVATAR_SIZE);
  header.writeUInt32BE(AVATAR_SIZE, 4);
  header.set([8, 6], 8);
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

export async function prepareAvatar(
  db: AppDatabase,
  files: MediaFiles,
  input: NonNullable<ProfileChanges["avatar"]>,
) {
  const png = avatarPng(input);
  const key = `avatars/${generateId(18)}.png`;
  await reserveFile(db, key);
  await files.put(key, png, { contentType: "image/png", cacheControl: "private, no-store" });
  return key;
}

export function avatarUrl(files: MediaFiles, key: string | null) {
  return key ? files.getUrl(checkAvatarKey(key), { expiresIn: 3600 }) : null;
}

export async function collectAvatars(db: AppDatabase, files: MediaFiles) {
  try {
    await collectFiles(db, files, 4, "avatar");
  } catch {
    // 保存済みの変更は取り消さず、未回収のキーを次回の処理に残す。
    console.error("Avatar cleanup is pending");
  }
}
