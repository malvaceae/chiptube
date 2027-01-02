"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Logo } from "@/components/shell/logo";
import { AccountMenu } from "@/components/shell/account-menu";
import { Icon } from "@/components/ui/icon";
import { panelActivation, retainPanelEnter } from "@/components/ui/panel-activation";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { Search } from "./search";

const earlySearch = `(() => {
  const header = document.currentScript.parentElement;
  const events = new AbortController();
  const options = { capture: true, signal: events.signal };
  const trigger = () => header.querySelector(".smSearch");
  const form = () => header.querySelector(".search");
  const field = () => form().elements.namedItem("q");
  const open = () => {
    const input = field();
    header.classList.add("searching");
    input.focus({ preventScroll: true });
    input.select();
  };
  const close = (restore) => {
    submitPending = false;
    field().value = field().defaultValue;
    header.classList.remove("searching");
    if (restore) trigger().focus({ preventScroll: true });
  };
  const isTrigger = (event) => trigger()?.contains(event.target);
  let enter = false, composing = false, submitPending = false;
  document.addEventListener("click", (event) => {
    if (event.defaultPrevented || !header.contains(event.target)) return;
    if (isTrigger(event)) {
      event.preventDefault();
      open();
    } else if (event.target.closest(".searchBack")) {
      event.preventDefault();
      close(true);
    } else if (event.target.closest(".erase")) {
      event.preventDefault();
      submitPending = false;
      field().value = "";
      field().focus();
    }
  }, options);
  document.addEventListener("keydown", (event) => {
    if (isTrigger(event) && event.key === "Enter") {
      event.preventDefault();
      if (event.isComposing || event.keyCode === 229) enter = false;
      else if (!event.repeat) enter = true;
    } else if (event.key === "Escape" && !event.defaultPrevented &&
      !event.isComposing && !composing && header.querySelector(".searchBack")?.offsetWidth &&
      !document.querySelector("dialog[open], :popover-open")) {
      event.preventDefault();
      close(form().contains(document.activeElement));
    }
  }, options);
  document.addEventListener("keyup", (event) => {
    if (event.key !== "Enter") return;
    const activate = enter && isTrigger(event) && !event.isComposing && event.keyCode !== 229;
    enter = false;
    if (activate) open();
  }, options);
  header.addEventListener("focusout", (event) => {
    if (isTrigger(event)) enter = false;
    if (submitPending && form().contains(event.target) && !form().contains(event.relatedTarget))
      submitPending = false;
  }, options);
  header.addEventListener("input", () => { submitPending = false; }, options);
  header.addEventListener("compositionstart", (event) => {
    if (event.target === field()) composing = true;
  }, options);
  header.addEventListener("compositionend", () => { composing = false; }, options);
  document.addEventListener("submit", (event) => {
    if (event.target !== form() || event.defaultPrevented) return;
    event.preventDefault();
    if (!composing) submitPending = true;
  }, options);
  header.addEventListener("search-hydrated", (event) => {
    event.detail.enter = enter && document.activeElement === trigger();
    event.detail.composing = composing;
    event.detail.submitPending = submitPending;
    events.abort();
  }, { once: true });
})();`;

export function Header({ home }: { home: boolean }) {
  const header = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const composing = useRef(false);
  const focusOnOpen = useRef(false);
  const [searching, setSearching] = useState(false);
  const locale = useLocale();

  useLayoutEffect(() => {
    const element = header.current!;
    const detail = { enter: false, composing: composing.current, submitPending: false };
    element.dispatchEvent(new CustomEvent("search-hydrated", { detail }));
    if (detail.enter) retainPanelEnter(trigger.current!);
    composing.current = detail.composing;
    if (element.classList.contains("searching") || document.activeElement === input.current)
      setSearching(true);
    if (detail.submitPending) {
      const field = input.current!;
      const form = field.form!;
      const value = field.value;
      // ハイドレーションのコミット後に、通常の検証と送信を1回だけ実行する。
      queueMicrotask(() => {
        if (form.isConnected && form.contains(document.activeElement) && field.value === value)
          form.requestSubmit();
      });
    }
  }, []);

  useLayoutEffect(() => {
    const header = input.current?.closest("header");
    if (!searching || !header) return;
    const root = document.documentElement.style;
    const observer = new ResizeObserver(([entry]) => {
      root.setProperty("--header-height", `${entry.borderBoxSize[0].blockSize}px`);
    });
    observer.observe(header, { box: "border-box" });
    return () => {
      observer.disconnect();
      root.removeProperty("--header-height");
    };
  }, [searching]);

  useLayoutEffect(() => {
    if (searching && focusOnOpen.current) {
      focusOnOpen.current = false;
      input.current?.focus({ preventScroll: true });
      input.current?.select();
    }
  }, [searching]);
  useEffect(() => {
    const find = (e: KeyboardEvent) => {
      if (
        e.key !== "/" ||
        e.defaultPrevented ||
        e.isComposing ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.shiftKey ||
        document.querySelector("dialog[open],.view.full")
      )
        return;
      if (
        e.target instanceof Element &&
        e.target.closest("button,input,select,a,textarea,[contenteditable]")
      )
        return;
      e.preventDefault();
      if (trigger.current?.offsetWidth) {
        focusOnOpen.current = true;
        setSearching(true);
      } else input.current?.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", find);
    return () => document.removeEventListener("keydown", find);
  }, []);
  return (
    <header ref={header} className={searching ? "top searching" : "top"} suppressHydrationWarning>
      {/* 起点が描画される前にネイティブの操作を受け取り、開いた状態をハイドレーション時に引き継ぐ。 */}
      <script
        type={typeof window === "undefined" ? "text/javascript" : "text/plain"}
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: earlySearch }}
      />
      <div className="frame line">
        <Logo
          home={home}
          onNavigate={() => {
            if (!home) return;
            input.current?.form?.reset();
            window.scrollTo(0, 0);
            document.getElementById("body")?.focus({ preventScroll: true });
          }}
        />
        <nav aria-label={t(locale, "mainNav")}>
          <Link className="gotoStudio" href="/studio">
            <Icon name="studio" size={16} />
            Studio
          </Link>
        </nav>
        <Search
          input={input}
          home={home}
          composingRef={composing}
          searching={searching}
          onOpen={() => setSearching(true)}
          onClose={(cancel) => {
            setSearching(false);
            if (cancel)
              requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
          }}
        />
        <div className="end line">
          <button
            type="button"
            ref={trigger}
            className="ib smSearch"
            aria-label={t(locale, "searchButton")}
            title={t(locale, "searchButton")}
            {...panelActivation}
            onClick={(event) => {
              if (event.defaultPrevented) return;
              focusOnOpen.current = true;
              setSearching(true);
            }}
          >
            <Icon name="search" />
          </button>
          <Link
            className="minor"
            href="/upload"
            scroll={false}
            title={t(locale, "uploadMidiCta")}
            aria-label={t(locale, "uploadMidiCta")}
          >
            <Icon name="up" size={17} />
            <span>{t(locale, "navUpload")}</span>
          </Link>
          <AccountMenu />
        </div>
      </div>
    </header>
  );
}
