import assert from "node:assert/strict";
import { it } from "node:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Mixer } from "@/app/(site)/tunes/[id]/mixer";
import { DisplayContext } from "@/hooks/use-preferences";
import { oneNote } from "./audio/player-fixture";
import { TuneDisplay } from "./audio/tune-display";
import { mixState, isAudible } from "./mix";

it("distinguishes mute settings from silence caused by other solos", () => {
  for (const [muted, solo, hasSolo, state, audible] of [
    [false, false, false, "mixNormal", true],
    [true, false, false, "mixMuted", false],
    [false, true, true, "solo", true],
    [true, true, true, "soloOverMute", true],
    [false, false, true, "excludedBySolo", false],
    [true, false, true, "mutedAndExcluded", false],
  ] as const) {
    const actual = mixState(muted, solo, hasSolo);
    assert.equal(actual, state);
    assert.equal(isAudible(actual), audible);
  }
});

it("keeps the mixer row during loading and retry without offering unavailable controls", () => {
  const preferences = {
    locale: "en",
    theme: "dark",
    color: "dark",
    setLocale() {},
    setTheme() {},
  } as const;
  function render(display: TuneDisplay | null, failure: ReactNode = null) {
    const mixer = createElement(Mixer, {
      display,
      failure,
      mutes: new Set<number>(),
      solos: new Set<number>(),
      clearSolos() {},
      mute() {},
      solo() {},
    });
    return renderToStaticMarkup(createElement(DisplayContext, { value: preferences }, mixer));
  }
  const loading = render(null);
  assert.match(loading, /class="mixbar"/);
  assert.doesNotMatch(loading, /<button/);
  const failed = render(null, createElement("div", { role: "alert" }, "Retry"));
  assert.match(failed, /class="mixbar"><div role="alert"/);
  assert.doesNotMatch(failed, /class="mixOpen"/);
  const ready = render(new TuneDisplay(oneNote(480)));
  assert.match(ready, /class="mixbar"/);
  assert.match(ready, /class="mixOpen"/);
});
