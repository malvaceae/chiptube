const paths = {
  play: "M6 4 20 12 6 20Z",
  pause: "M6 4h4v16H6zM14 4h4v16h-4z",
  stop: "M5 5h14v14H5z",
  record: "M12 5a7 7 0 1 1 0 14 7 7 0 1 1 0-14",
  close: "M6 6l12 12M18 6 6 18",
  check: "m4 12 5 5L20 6",
  loop: "M4 10V8a3 3 0 0 1 3-3h13m-3-3 3 3-3 3M20 14v2a3 3 0 0 1-3 3H4m3 3-3-3 3-3",
  volume: "M3 9h4l5-4v14l-5-4H3ZM16 9a5 5 0 0 1 0 6M19 6a9 9 0 0 1 0 12",
  silent: "M3 9h4l5-4v14l-5-4H3ZM16 10l5 5m0-5-5 5",
  expand: "M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6",
  collapse: "M10 4v6H4m10-6v6h6m0 4h-6v6m-4 0v-6H4",
  undo: "M4 11h10a6 6 0 0 1 6 6v2M9 6l-5 5 5 5",
  redo: "M20 11H10a6 6 0 0 0-6 6v2m11-13 5 5-5 5",
  back: "M20 12H4m7-7-7 7 7 7",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6",
  upload: "M12 16V3M7 8l5-5 5 5M4 15v5h16v-5",
  download: "M12 3v13m-5-5 5 5 5-5M4 17v3h16v-3",
  user: "M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1",
  keyboard: "M2 5h20v14H2zM7 5v7m5-7v7m5-7v7",
  heart: "M12 21 4 13C-3 6 7 0 12 7c5-7 15-1 8 6Z",
  alert: "M12 3 2 20h20ZM12 9v4m0 3v.25",
};

export type IconName = keyof typeof paths;

export function Icon({ name, filled = false }: { name: IconName; filled?: boolean }) {
  const solid =
    filled || name === "play" || name === "pause" || name === "stop" || name === "record";
  return (
    <svg
      width="20"
      height="20"
      className="shrink-0"
      viewBox="0 0 24 24"
      fill={solid ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
