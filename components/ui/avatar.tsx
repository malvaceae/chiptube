import { getTrackColor } from "./track-color";

export function Avatar({ username }: { username: string }) {
  let seed = 0;
  for (const char of username) seed = (Math.imul(31, seed) + char.charCodeAt(0)) >>> 0;
  let pixels = "";
  for (let y = 0; y < 6; y++) {
    for (let x = 0; x < 4; x++) {
      if ((x * 13 + y * (seed + 3) + seed * 7) % 7 < 3 || y === 3)
        pixels += `M${x + 1} ${y + 2}h1v1h-1zM${7 - x} ${y + 2}h1v1h-1z`;
    }
  }
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 9 9"
      width="32"
      height="32"
      className="shrink-0 rounded-full bg-surface"
      fill={getTrackColor(seed)}
    >
      <rect width="9" height="9" opacity=".19" />
      <path d={pixels} />
      <path d="M3 5h1v1H3zm2 0h1v1H5z" fill="var(--surface)" />
    </svg>
  );
}
