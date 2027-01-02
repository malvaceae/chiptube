"use client";

import Image from "next/image";
import { AVATAR_SIZE } from "@/lib/validation/schemas";
import { useRef, useState } from "react";
import { users, type TuneAuthor } from "cdk-blocks";
import { getTrackColor } from "./track-color";

const refreshing = new Map<string, Promise<string | null>>();

function refreshAvatar({ id, username }: TuneAuthor) {
  const current = refreshing.get(id);
  if (current) return current;
  // 期限後に遅延読み込みされた画像だけ再取得する。ユーザー名が再利用されても別人の画像を出さない。
  const request = users
    .getByUsername(username, { limit: 1 })
    .then((data) => (data?.profile.id === id ? (data.profile.avatar ?? null) : null))
    .finally(() => refreshing.delete(id));
  refreshing.set(id, request);
  return request;
}

export function Avatar({
  user,
  username = user.username,
  preview,
}: {
  user: TuneAuthor;
  username?: string;
  preview?: string | null;
}) {
  const image = preview === undefined ? user.avatar : preview;
  if (!image) return <Pixels username={username} />;
  return <Picture key={image} user={user} username={username} image={image} />;
}

function Picture({ user, username, image }: { user: TuneAuthor; username: string; image: string }) {
  const [source, setSource] = useState<string | null>(image);
  const retried = useRef(false);
  if (!source) return <Pixels username={username} />;
  return (
    <Image
      width={AVATAR_SIZE}
      height={AVATAR_SIZE}
      unoptimized
      className="avatar"
      src={source}
      alt=""
      onError={() => {
        setSource(null);
        if (retried.current || image.startsWith("data:")) return;
        retried.current = true;
        void refreshAvatar(user).then(
          (url) => {
            if (url && url !== image) setSource(url);
          },
          () => setSource(null),
        );
      }}
    />
  );
}

function Pixels({ username }: { username: string }) {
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
