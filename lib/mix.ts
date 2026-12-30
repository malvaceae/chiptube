export function mixState(muted: boolean, solo: boolean, hasSolo: boolean) {
  if (solo) return muted ? "soloOverMute" : "solo";
  if (hasSolo) return muted ? "mutedAndExcluded" : "excludedBySolo";
  return muted ? "mixMuted" : "mixNormal";
}

export function isAudible(state: ReturnType<typeof mixState>) {
  return state === "mixNormal" || state === "solo" || state === "soloOverMute";
}
