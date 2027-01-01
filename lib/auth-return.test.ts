import assert from "node:assert/strict";
import { test } from "node:test";
import { signInReturnPath, takeFeedReturnPath, takePublishTarget } from "./auth-return";

test("sign-in returns only to known application routes without repeating a Studio import", () => {
  const target = (path: string) => signInReturnPath(new URL("https://example.test" + path));
  for (const path of [
    "/upload",
    "/studio",
    "/watch?v=Abc-_",
    "/@music",
    "/@A_b-3",
    "/settings",
    "/settings?tab=tunes",
    "/settings?tab=likes",
  ])
    assert.equal(target(path), path);
  assert.equal(target("/studio?v=source"), "/studio");
  assert.equal(target("/studio?tune=source"), "/studio");
  assert.equal(target("/@music?next=//example.org#private"), "/@music");
  assert.equal(target("/settings?tab=other"), "/settings");
  assert.equal(target("/settings?tab=likes&tab=profile"), "/settings");
  assert.equal(target("/?q=private+%23private&sort=latest"), "/?resume=feed");
  assert.equal(takeFeedReturnPath(), "/?sort=latest&q=private+%23private");
  assert.equal(takeFeedReturnPath(), "/");
  assert.equal(target("/settings?tab=profile&next=other"), "/settings?tab=profile");
  for (const path of [
    "//example.org/path",
    "/tunes/abc",
    "/watch?v=abc%2Fother",
    "/watch?v=%20abc",
    "/watch?v=abc&v=abc",
    "/watch?v=abc&v=",
    "/watch?v=",
    "/watch",
    "/watch?v=" + "a".repeat(65),
    "/users/a",
    "/tunes/abc%2Fother",
    "/users/music",
    "/profile/music",
    "/music",
    "/@",
    "/@ab",
    "/@" + "a".repeat(31),
    "/@@music",
    "/@music/",
    "/@music/other",
    "/@music.example",
    "/@music%2Fother",
    "/@music%5Cother",
    "/@music%20",
    "/%40music",
    "//@music",
    "/tunes/abc/other",
    "/?secret=private",
    "#test",
  ])
    assert.equal(target(path), "/");
});

test("watch sign-in preserves the exact ID and drops unrelated query values", () => {
  for (const length of [1, 11, 12, 22, 64]) {
    const id = "A_b-0z".repeat(11).slice(0, length);
    const url = new URL("https://example.test/watch?next=//other&v=" + id + "#fragment");
    assert.equal(signInReturnPath(url), "/watch?v=" + id);
  }
});

test("only a return from Studio upload resumes the saved project, once", () => {
  const studio = new URL("https://example.test/studio");
  const target = signInReturnPath(studio, "draft-id");
  assert.equal(target, "/studio?resume=publish");
  const returned = new URL(target, studio);
  assert.equal(takePublishTarget(returned), "draft-id");
  assert.equal(takePublishTarget(returned), null);
  signInReturnPath(studio, "cancelled-id");
  assert.equal(takePublishTarget(studio), null);
  assert.equal(takePublishTarget(returned), null);
});

test("sign-in keeps only valid feed filters in the tab, without accepting a return URL", (t) => {
  const url = new URL("https://example.test/?sort=popular&q=%23ABC+C%23+%23piano&next=//other");
  assert.equal(signInReturnPath(url), "/?resume=feed");
  assert.equal(takeFeedReturnPath(), "/?sort=popular&q=C%23+%23abc+%23piano");
  url.searchParams.set("q", "🎹".repeat(50) + " #C++");
  assert.equal(signInReturnPath(url), "/?resume=feed");
  assert.equal(new URL(takeFeedReturnPath(), url).searchParams.get("q"), "🎹".repeat(50) + " #c++");
  url.searchParams.set("q", "#!!!");
  assert.equal(signInReturnPath(url), "/");
  sessionStorage.setItem("chiptube:sign-in:feed", "q=%23!!!&sort=popular");
  assert.equal(takeFeedReturnPath(), "/");
  url.searchParams.set("q", "x".repeat(101));
  assert.equal(signInReturnPath(url), "/");
  assert.equal(takeFeedReturnPath(), "/");
  url.searchParams.delete("q");
  t.mock.method(Storage.prototype, "setItem", () => {
    throw new DOMException("Storage unavailable", "SecurityError");
  });
  assert.equal(signInReturnPath(url), "/");
  assert.equal(takeFeedReturnPath(), "/");
});
