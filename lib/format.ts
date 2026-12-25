export function formatDurationMs(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function formatSeconds(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(clamped / 60);
  const rem = clamped % 60;
  return `${String(minutes).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

export function formatRelativeDate(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toISOString().slice(0, 10);
}

/** DESIGN.md 6.5 のトラック・波形固定8色パレット */
export const TRACK_PALETTE = [
  "#22D3EE",
  "#F59E0B",
  "#FB7185",
  "#A78BFA",
  "#34D399",
  "#60A5FA",
  "#FB923C",
  "#A3E635",
] as const;

export function getTrackColor(index: number): string {
  return TRACK_PALETTE[
    ((index % TRACK_PALETTE.length) + TRACK_PALETTE.length) % TRACK_PALETTE.length
  ];
}
