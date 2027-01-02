import { crc32, deflateSync } from "node:zlib";
import { ApiError } from "aws-cdk-blocks";
import { AVATAR_SIZE, type ProfileChanges } from "../lib/validation/schemas";

function chunk(type: string, data: Buffer) {
  const bytes = Buffer.alloc(12 + data.length);
  bytes.writeUInt32BE(data.length);
  bytes.write(type, 4, "ascii");
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

export function avatarPng(input: NonNullable<ProfileChanges["avatar"]>) {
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
  const png = Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return "data:image/png;base64," + png.toString("base64");
}
