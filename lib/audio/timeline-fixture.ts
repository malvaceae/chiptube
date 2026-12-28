import type { SynthEngine } from "../../public/worklets/synth-engine.js";
import { prepareTimeline } from "../../public/worklets/midi-timeline.js";
import type { TimelineEvent } from "./protocol";

export function loadTimeline(
  engine: SynthEngine,
  events: TimelineEvent[],
  durationSeconds: number,
) {
  engine.loadTimeline(prepareTimeline(events, durationSeconds, engine.sampleRate));
}
