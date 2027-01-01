import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DisplayContext } from "../hooks/use-preferences";
import GlobalError from "../app/global-error";

test("like button announces a fixed count-bearing name and conveys state via aria-pressed", async (ctx) => {
  const api = registerHooks({
    resolve(name, context, next) {
      if (name === "cdk-blocks")
        return {
          url: "data:text/javascript,export const users={},tunes={},authApi={}",
          shortCircuit: true,
        };
      return next(name, context);
    },
  });
  ctx.after(() => api.deregister());
  const { CurrentUser } = await import("../hooks/use-current-user");
  const { LikeButton } = await import("../components/catalog/like-button");
  const session = {
    user: {
      id: "u1",
      username: "example_user",
      displayName: "Example",
      bio: "",
      createdAt: "2026-12-01T00:00:00Z",
      deleting: false,
    },
    loading: false,
    problem: null,
    signOutVersion: 0,
    retry() {},
    refresh() {},
    recheckAccount() {},
    isCurrentAccount: () => true,
    signIn() {},
    signOut: async () => true,
    profileSaved() {},
  } as const;

  for (const [locale, expected] of [
    ["ja", "いいね 1,234"],
    ["en", "Like 1,234"],
  ] as const) {
    for (const initial of [true, false]) {
      const html = renderToStaticMarkup(
        createElement(
          DisplayContext,
          { value: { locale, theme: "dark", color: "dark", setTheme() {}, setLocale() {} } },
          createElement(
            CurrentUser,
            { value: session },
            createElement(LikeButton, { id: "t1", initial, count: 1234 }),
          ),
        ),
      );
      assert.match(html, new RegExp(`aria-label="${expected}"`));
      assert.match(html, new RegExp(`aria-pressed="${initial}"`));
      assert.doesNotMatch(html, /title=/);
      assert.doesNotMatch(html, /disabled=""/);
    }
  }
});

test("global-error defaults to English dark with alert heading color and valid button font", () => {
  const html = renderToStaticMarkup(createElement(GlobalError, { retry() {} }));
  assert.match(html, /^<html lang="en" data-theme="dark">/);
  assert.match(html, /h1\[role="alert"\]\s*\{\s*color:\s*var\(--red\);/);
  assert.match(html, /font-family:\s*inherit;\s*font-size:\s*13px;\s*font-weight:\s*650;/);
  assert.doesNotMatch(html, /prefers-color-scheme/);
  assert.match(html, /<body>.*<main id="body" tabindex="-1">/);
  assert.match(html, /<h1 role="alert">Something went wrong<\/h1>/);
  assert.match(html, /<button[^>]*type="button"[^>]*>Try again<\/button>/);
});
