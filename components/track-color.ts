const trackProperties = Array.from({ length: 8 }, (_, i) => `--track-${i + 1}`);

export function getTrackColor(index: number): string {
  const count = trackProperties.length;
  return `var(${trackProperties[((index % count) + count) % count]})`;
}

export function readPianoColors(canvas: HTMLCanvasElement) {
  const style = getComputedStyle(canvas);
  const color = (property: string) => style.getPropertyValue(property).trim();
  return {
    background: color("--canvas"),
    line: color("--border"),
    whiteKey: color("--white-key"),
    blackKey: color("--black-key"),
    keyEdge: color("--outline"),
    tracks: trackProperties.map(color),
  };
}
