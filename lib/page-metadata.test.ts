import assert from "node:assert/strict";
import { test } from "node:test";
import {
  feedMetadataState,
  fixedMetadata,
  profileMetadata,
  scriptJson,
  tuneMetadata,
  websiteJsonLd,
} from "./page-metadata";

test("fixed metadata uses the display language, keeps search text out of social metadata and respects feed routing", () => {
  assert.equal(fixedMetadata("terms", "en", false).title, "Terms of Use | ChipTube");
  assert.equal(fixedMetadata("terms", "ja", false).title, "利用規約 | ChipTube");
  assert.match(String(fixedMetadata("privacy", "ja", false).description), /個人情報/);

  const search = feedMetadataState({ q: [" <& 🎵 #chip ", "ignored"], sort: "popular" });
  assert.deepEqual(search, { page: "search", query: "<& 🎵 #chip" });
  const meta = fixedMetadata(search.page, "ja", false, search.query);
  assert.equal(meta.title, "検索 · <& 🎵 #chip | ChipTube");
  assert.deepEqual(meta.robots, { index: false, follow: false });
  assert.equal(meta.openGraph, null);
  assert.equal(meta.twitter, null);
  assert.equal(meta.alternates, null);
  assert.deepEqual(feedMetadataState({ q: "hidden", resume: "feed" }), {
    page: "resume",
    query: "",
  });
  assert.deepEqual(feedMetadataState({ sort: ["latest", "popular"] }), { page: "home", query: "" });
  assert.equal(feedMetadataState({ q: ["", "ignored"], resume: ["feed", "other"] }).page, "home");
});

test("only the eligible public routes have canonical and social URLs on the trusted origin", () => {
  const home = fixedMetadata("home", "en", false);
  assert.equal(home.alternates?.canonical, "https://chiptu.be/");
  assert.equal(home.openGraph?.url, "https://chiptu.be/");
  assert.equal(home.robots, undefined);

  const profile = { displayName: "<Chip & 音>", username: "chip_demo", bio: "" };
  const en = profileMetadata(profile, "en", false);
  const ja = profileMetadata(profile, "ja", false);
  assert.equal(ja.title, "<Chip & 音> (@chip_demo) | ChipTube");
  assert.equal(ja.openGraph?.url, "https://chiptu.be/@chip_demo");
  assert.match(String(en.description), /Published MIDI tunes by/);
  assert.match(String(ja.description), /さんがChipTube/);

  assert.equal(fixedMetadata("draft", "en", false).title, "Draft | ChipTube");
  assert.equal(fixedMetadata("draft", "ja", false).title, "下書き | ChipTube");

  const studio = fixedMetadata("studio", "ja", false);
  assert.equal(studio.alternates?.canonical, "https://chiptu.be/studio");
  const project = fixedMetadata("studio", "ja", false, "", true);
  assert.equal(project.title, studio.title);
  assert.equal(project.description, studio.description);
  for (const meta of [
    project,
    fixedMetadata("upload", "ja", false),
    fixedMetadata("settings", "en", false),
    fixedMetadata("draft", "ja", false),
    fixedMetadata("error", "ja", false),
    fixedMetadata("missing", "ja", false),
    fixedMetadata("resume", "ja", false),
    fixedMetadata("studio", "ja", true),
    fixedMetadata("home", "en", true),
    profileMetadata(profile, "ja", true),
  ]) {
    assert.deepEqual(meta.robots, { index: false, follow: false });
    assert.equal(meta.alternates?.canonical, undefined);
    assert.equal(meta.openGraph, null);
    assert.equal(meta.twitter, null);
  }
});

test("published watch metadata preserves ID case, title and summary and compacts at grapheme boundaries", () => {
  const tune = {
    id: "MidiABC123",
    title: "<A & B> 🎵",
    author: { displayName: "chip" },
    bpm: 120,
    durationMs: 62000,
    description: " first\n line  " + "👩‍👩‍👧‍👧".repeat(100),
  };
  const metadata = tuneMetadata(tune, false);
  assert.equal(metadata.alternates?.canonical, "https://chiptu.be/watch?v=MidiABC123");
  assert.equal(metadata.title, "<A & B> 🎵 | ChipTube");
  const prefix = "chip · 120 BPM · 01:02 — first line ";
  const description = String(metadata.description);
  assert.ok(description.startsWith(prefix));
  assert.ok(description.length <= 160);
  assert.match(description.slice(prefix.length), /^(👩‍👩‍👧‍👧)+…$/u);
  assert.equal(metadata.openGraph?.description, description);
  const image = {
    url: "https://chiptu.be/og/watch?v=MidiABC123",
    alt: "<A & B> 🎵 — chip · 120 BPM · 01:02",
    width: 1200,
    height: 630,
    type: "image/png",
  };
  assert.deepEqual(metadata.openGraph?.images, [image]);
  assert.deepEqual(metadata.twitter?.images, [image]);
  assert.ok(metadata.twitter && "card" in metadata.twitter);
  assert.equal(metadata.twitter.card, "summary_large_image");
  assert.deepEqual(tuneMetadata({ ...tune, id: "MiXeD+/&~" }, false).openGraph?.images, [
    { ...image, url: "https://chiptu.be/og/watch?v=MiXeD%2B%2F%26~" },
  ]);
  const preview = tuneMetadata(tune, true);
  assert.equal(preview.openGraph, null);
  assert.equal(preview.twitter, null);
});

test("WebSite JSON-LD contains only website identity and safely serializes script text", () => {
  assert.deepEqual(JSON.parse(websiteJsonLd), {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "ChipTube",
    url: "https://chiptu.be/",
  });
  const value = { name: '</script><img src=x onerror="x"> & 🎵' };
  assert.ok(!scriptJson(value).includes("<"));
  assert.deepEqual(JSON.parse(scriptJson(value)), value);
});

test("public home, Studio and channel share the common image with Open Graph and X", () => {
  const image = {
    url: "https://chiptu.be/og",
    alt: "ChipTube — Make MIDI music in your browser.",
    width: 1200,
    height: 630,
    type: "image/png",
  };
  for (const metadata of [
    fixedMetadata("home", "en", false),
    fixedMetadata("studio", "ja", false),
    profileMetadata({ displayName: "音", username: "chip_demo", bio: "" }, "ja", false),
  ]) {
    assert.deepEqual(metadata.openGraph?.images, [image]);
    assert.deepEqual(metadata.twitter, {
      title: metadata.title,
      description: metadata.description,
      card: "summary_large_image",
      images: [image],
    });
  }
  for (const page of ["terms", "privacy"] as const) {
    const metadata = fixedMetadata(page, "en", false);
    assert.equal(metadata.openGraph, null);
    assert.equal(metadata.twitter, null);
  }
});
