"use client";

import Image from "next/image";
import { AVATAR_SIZE } from "@/lib/validation/schemas";
import { useState } from "react";
import { getTrackColor } from "./track-color";

export function Avatar({ username, image }: { username: string; image?: string | null }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (image?.startsWith("data:image/png;base64,") && image !== failed)
    return (
      <Image
        width={AVATAR_SIZE}
        height={AVATAR_SIZE}
        unoptimized
        className="avatar"
        src={image}
        alt=""
        onError={() => setFailed(image)}
      />
    );
  let seed = 0;
  for (const character of username) seed = (Math.imul(31, seed) + character.codePointAt(0)!) >>> 0;
  const color = getTrackColor(seed);
  const pixels = [];
  for (let y = 0; y < 6; y++)
    for (let x = 0; x < 4; x++) {
      if ((x * 13 + y * (seed + 3) + seed * 7) % 7 < 3 || y === 3)
        pixels.push(`M${x + 1} ${y + 2}h1v1h-1zM${7 - x} ${y + 2}h1v1h-1z`);
    }
  return (
    <svg className="avatar" viewBox="0 0 9 9" aria-hidden="true">
      <rect width="9" height="9" fill={color} opacity=".19" />
      <path d={pixels.join("")} fill={color} />
      <path d="M3 5h1v1H3zm2 0h1v1H5z" fill="#131620" />
    </svg>
  );
}
