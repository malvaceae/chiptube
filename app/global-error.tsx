"use client";

import { useEffect, useRef, useSyncExternalStore, useTransition } from "react";

import { fixedCopy } from "@/lib/page-metadata";

type Locale = "en" | "ja";
type Color = "dark" | "light";

const TEXT = {
  en: {
    heading: "Something went wrong",
    retry: "Try again",
    loading: "Loading...",
  },
  ja: {
    heading: "エラーが発生しました",
    retry: "再試行",
    loading: "読み込み中...",
  },
} as const;

const STYLES = `
* { box-sizing: border-box; }
:root {
  color-scheme: dark;
  --bg: #0b0d12;
  --fg: #f1f5f9;
  --a: #22d3ee;
  --aText: #071821;
  --red: #ff7187;
  --target: 28px;
}
:root[data-theme="light"] {
  color-scheme: light;
  --bg: #f5f5f0;
  --fg: #18181b;
  --a: #086c83;
  --aText: #ffffff;
  --red: #b51e39;
}
@media (max-width: 959px), (pointer: coarse) {
  :root { --target: 44px; }
}
body, h1 { margin: 0; }
body {
  font: 14px/1.55 "Segoe UI", "Yu Gothic UI", Meiryo, system-ui, sans-serif;
  background: var(--bg);
  color: var(--fg);
}
main {
  margin: 90px auto;
  max-width: 1560px;
  padding-inline: max(16px, env(safe-area-inset-left)) max(16px, env(safe-area-inset-right));
  text-align: center;
}
h1 {
  font-size: clamp(20px, 2vw, 27px);
  line-height: 1.35;
  letter-spacing: -0.02em;
  overflow-wrap: anywhere;
}
h1[role="alert"] {
  color: var(--red);
}
button {
  position: relative;
  isolation: isolate;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-top: 16px;
  min-width: 8em;
  min-height: max(36px, var(--target));
  padding: 0 14px;
  border: 0;
  border-radius: 4px;
  background: none;
  color: var(--aText);
  font-family: inherit;
  font-size: 13px;
  font-weight: 650;
  line-height: 1.3;
  cursor: pointer;
  touch-action: manipulation;
}
button::before {
  content: "";
  position: absolute;
  z-index: -1;
  pointer-events: none;
  inset-block: clamp(0px, 50% - 18px, 6px);
  inset-inline: 0;
  border-radius: inherit;
  background: var(--a);
}
button[aria-disabled="true"] {
  opacity: 0.42;
  cursor: progress;
}
button:focus-visible {
  outline: 2.5px solid var(--a);
  outline-offset: 3px;
}
@media (hover: hover) {
  button:hover:not([aria-disabled="true"]) {
    filter: brightness(1.12);
  }
}
@media (forced-colors: active) {
  button::before {
    border: 1px solid ButtonText;
  }
}
`;

function readClientDisplay(): { locale: Locale; color: Color } {
  let locale: Locale = "en";
  let color: Color = "dark";
  try {
    const entry = document.cookie
      .split("; ")
      .find((part) => part.startsWith("chiptube-display="))
      ?.slice("chiptube-display=".length);
    if (entry) {
      const [lang, mode, resolved] = entry.split(".");
      if (lang === "ja" || lang === "en") locale = lang;
      if (mode === "light" || mode === "dark") color = mode;
      else if (mode === "system" && (resolved === "light" || resolved === "dark")) color = resolved;
    }
  } catch {
    // Cookieが読めない環境では保存値と既定値 (英語・ダーク) を使う。
  }
  try {
    const storedLocale = localStorage.getItem("chiptube:locale");
    if (storedLocale === "ja" || storedLocale === "en") locale = storedLocale;
    const storedTheme = localStorage.getItem("chiptube:theme");
    if (storedTheme === "light" || storedTheme === "dark") color = storedTheme;
    else if (storedTheme === "system")
      color = window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  } catch {
    // localStorageが使えない場合は既定値を使う。
  }
  return { locale, color };
}

const SERVER_DISPLAY: { locale: Locale; color: Color } = { locale: "en", color: "dark" };
const subscribeNoop = () => () => {};
let clientDisplay: { locale: Locale; color: Color } | null = null;

function getClientDisplay() {
  clientDisplay ??= readClientDisplay();
  return clientDisplay;
}

export default function GlobalError({ retry }: { error?: unknown; retry: () => void }) {
  const display = useSyncExternalStore(subscribeNoop, getClientDisplay, () => SERVER_DISPLAY);
  const [pending, startRetry] = useTransition();
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (document.activeElement === document.body) button.current?.focus();
  }, []);

  const copy = TEXT[display.locale];
  const metadata = fixedCopy("error", display.locale);
  return (
    <html lang={display.locale} data-theme={display.color}>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <title>{metadata.title}</title>
        <meta name="description" content={metadata.description} />
        <meta name="robots" content="noindex, nofollow" />
        <style>{STYLES}</style>
      </head>
      <body>
        <main id="body" tabIndex={-1}>
          <h1 role="alert">{copy.heading}</h1>
          <button
            ref={button}
            type="button"
            aria-disabled={pending}
            aria-busy={pending}
            onKeyDown={(event) => {
              if (event.repeat && event.key === "Enter") event.preventDefault();
            }}
            onClick={() => {
              if (!pending) startRetry(retry);
            }}
          >
            {pending ? copy.loading : copy.retry}
          </button>
        </main>
      </body>
    </html>
  );
}
