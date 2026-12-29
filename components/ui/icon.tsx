const paths = {
  gear: "M10 3h4l.6 2.1 1.5.9 2.2-.6 2 3.4-1.6 1.7v2.8l1.6 1.8-2 3.5-2.3-.7-1.4.9L14 21h-4l-.6-2.2-1.4-.9-2.3.7-2-3.5 1.6-1.8v-2.8L3.7 8.8l2-3.4 2.2.6 1.5-.9zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  globe: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M3 12h18M12 3Q4 12 12 21Q20 12 12 3",
  search: "M17 17l4.5 4.5 M19 10.5a8.5 8.5 0 1 1-17 0a8.5 8.5 0 0 1 17 0",
  back: "M19 12H5m7-7-7 7 7 7",
  prev: "M15 5l-7 7 7 7",
  next: "M9 5l7 7-7 7",
  down: "M6 9l6 6 6-6",
  close: "M5 5l14 14M19 5 5 19",
  plus: "M12 4v16M4 12h16",
  folder: "M2 19V5h7l2 3h11v11zM2 10h20",
  save: "M5 3h12l4 4v14H3V3zM8 3v6h8V3M8 21v-7h8v7",
  studio: "M3 4h18v16H3zM7 15v5m5-5v5m5-5v5M9 4v8m6-8v8",
  up: "M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5",
  download: "M12 3v12m5-5-5 5-5-5M4 16v5h16v-5",
  pause: "M7 5h3v14H7zm7 0h3v14h-3z",
  play: "M6 3.5 21 12 6 20.5z",
  stop: "M5 5h14v14H5z",
  record: "M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
  speaker: "M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14",
  muted: "M3 9h4l5-4v14l-5-4H3zM16 9l6 6m0-6-6 6",
  loop: "M3 11V7a2 2 0 0 1 2-2h14m-3-3 3 3-3 3M21 13v4a2 2 0 0 1-2 2H5m3 3-3-3 3-3",
  expand: "M3 9V4h6m6 0h6v5M3 15v5h6m6 0h6v-5",
  heart: "M12 21 3.5 12C-2 5.5 6 .5 10 5l2 2 2-2C18 .5 26 5.5 20.5 12z",
  share: "M8 8l4-5 4 5M12 3v12M6 11H4v10h16V11h-2",
  track: "M3 4h4v3H3zM11 5.5h10M3 11h4v3H3zM11 12.5h10M3 18h4v3H3zM11 19.5h10",
  undo: "M8 4 2 10l6 6M3 10h11c5 0 7 3 7 9",
  redo: "M16 4l6 6-6 6m5-6H10c-5 0-7 3-7 9",
  mixer: "M5 3v11m0 4v3m-2-7h4v4H3zM12 3v3m0 4v11M10 6h4v4h-4zM19 3v9m0 4v5m-2-9h4v4h-4z",
  check: "M4 12l5 5L20 6",
  menu: "M4 6h16M4 12h16M4 18h16",
  time: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v6l4 2",
  sort: "M6 20V4M3 7l3-3 3 3m4 0h8m-8 5h6m-6 5h4",
  edit: "M3 21l5-1 13-13-4-4L4 16zM14 6l4 4",
  minus: "M5 12h14",
  dot: "M5 11h1v2H5zm7 0h1v2h-1zm7 0h1v2h-1z",
  sun: "M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M19 5l-1.5 1.5m-11 11L5 19M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0",
  moon: "M20 15A9 9 0 0 1 9 3a9 9 0 1 0 11 12",
  person: "M17 8a5 5 0 1 1-10 0 5 5 0 0 1 10 0M4 21c0-9 16-9 16 0",
  pencil: "M3 21l5-1L21 7l-4-4L4 16zM14 6l4 4",
  fit: "M8 4v4H4m16 0h-4V4M8 20v-4H4m12 4v-4h4",
  waves: "M3 9v6m4-9v12m5-15v18m5-14v10m4-8v6",
  copy: "M8 8h12v13H8zM15 5V3H3v13h2",
};

export type IconName = keyof typeof paths;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  const filled = ["play", "pause", "stop", "record", "dot"].includes(name);
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
