export class PlaybackLoadError extends Error {
  constructor(
    readonly source: "network" | "soundFont",
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : "Failed to load playback data.", { cause });
    this.name = "PlaybackLoadError";
  }
}
