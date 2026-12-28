import { SmfParseError } from "@/lib/midi";
import type { MessageKey } from "@/lib/i18n";

export function midiReadError(error: unknown): MessageKey {
  if (error instanceof SmfParseError) {
    switch (error.code) {
      case "FILE_TOO_LARGE":
        return "midiTooLarge";
      case "TOO_MANY_EVENTS":
      case "TOO_MANY_NOTES":
      case "TOO_MANY_TRACKS":
      case "DURATION_TOO_LONG":
        return "midiTooComplex";
      case "PATTERN_REQUIRED":
        return "midiNeedsPattern";
      case "UNSUPPORTED_FORMAT":
      case "UNSUPPORTED_TIME_DIVISION":
        return "unsupportedMidi";
    }
  }
  return "readMidiFailed";
}
