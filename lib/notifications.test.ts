import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { jsx } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { Notifications } from "../components/ui/notifications";
import { DisplayContext } from "../hooks/use-preferences";
import { t } from "./i18n";

test("only an unconfirmed sign-out has a visible localized status message", () => {
  for (const locale of ["ja", "en"] as const) {
    const value = { locale, color: "dark", theme: "dark", setLocale() {}, setTheme() {} } as const;
    const render = (failedSignOut: number | null) =>
      renderToStaticMarkup(
        createElement(
          DisplayContext,
          { value },
          jsx(Notifications, { failedSignOut, children: null }),
        ),
      );
    assert.equal(render(null), '<div class="toastSlot"><output id="toast"></output></div>');
    assert.equal(
      render(1),
      '<div class="toastSlot"><output id="toast" class="up">' +
        t(locale, "signOutFailed") +
        "</output></div>",
    );
  }
});
