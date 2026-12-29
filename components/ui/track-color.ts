const trackProperties = Array.from({ length: 8 }, (_, i) => `--track-${i + 1}`);

export function getTrackColor(index: number): string {
  const count = trackProperties.length;
  return `var(${trackProperties[((index % count) + count) % count]})`;
}

export function readTrackColors(canvas: HTMLCanvasElement) {
  const style = getComputedStyle(canvas);
  return trackProperties.map((property) => style.getPropertyValue(property).trim());
}
