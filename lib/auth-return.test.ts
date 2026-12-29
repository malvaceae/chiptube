import assert from "node:assert/strict";
import { test } from "node:test";
import { signInReturnPath } from "./auth-return";

test("sign-in returns only to known application routes without repeating a Studio import", () => {
  const target = (path: string) => signInReturnPath(new URL("https://example.test" + path));
  for (const path of [
    "/upload",
    "/studio",
    "/tunes/abc-_",
    "/users/music",
    "/settings",
    "/settings?tab=tunes",
    "/settings?tab=likes",
  ])
    assert.equal(target(path), path);
  assert.equal(target("/studio?tune=source"), "/studio");
  assert.equal(target("/settings?tab=other"), "/settings");
  assert.equal(target("/settings?tab=likes&tab=profile"), "/settings");
  assert.equal(target("/?q=private&tag=private&sort=latest"), "/");
  assert.equal(target("/settings?tab=profile&next=other"), "/settings?tab=profile");
  for (const path of [
    "//example.org/path",
    "/tunes/abc%2Fother",
    "/users/a",
    "/tunes/abc/other",
    "/?secret=private",
    "#test",
  ])
    assert.equal(target(path), "/");
});
