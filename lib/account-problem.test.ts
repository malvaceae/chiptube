import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DisplayContext } from "../hooks/use-preferences";
import { t } from "./i18n";

test("each account retry describes its own current message", async (ctx) => {
  // 表示の検証には開発サーバーが生成するAPIクライアントは不要。
  const api = registerHooks({
    resolve(name, context, next) {
      if (name === "cdk-blocks")
        return { url: "data:text/javascript,export const users={},authApi={}", shortCircuit: true };
      return next(name, context);
    },
  });
  ctx.after(() => api.deregister());
  const { CurrentUser } = await import("../hooks/use-current-user");
  const { AccountProblem } = await import("../components/shell/current-user");
  const value = {
    locale: "en",
    theme: "dark",
    color: "dark",
    setTheme() {},
    setLocale() {},
  } as const;
  for (const loading of [false, true]) {
    const session = {
      user: null,
      loading,
      problem: "signOutFailed",
      signOutVersion: 1,
      retry() {},
      refresh() {},
      recheckAccount() {},
      isCurrentAccount: () => true,
      signIn() {},
      signOut: async () => false,
      profileSaved() {},
    } as const;
    const html = renderToStaticMarkup(
      createElement(
        DisplayContext,
        { value },
        createElement(
          CurrentUser,
          { value: session },
          createElement(
            Fragment,
            null,
            createElement(AccountProblem, {}),
            createElement(AccountProblem, { inModal: true }),
          ),
        ),
      ),
    );
    const descriptions = Array.from(html.matchAll(/aria-describedby="([^"]+)"/g), (m) => m[1]);
    assert.equal(descriptions.length, 2);
    assert.equal(new Set(descriptions).size, 2);
    const message = t("en", loading ? "loading" : "signOutFailed");
    const ids = Array.from(html.matchAll(/<(?:output|p) id="([^"]+)"[^>]*>([^<]+)</g), (m) => {
      assert.equal(m[2], message);
      return m[1];
    });
    assert.deepEqual(descriptions, ids);
  }
});
