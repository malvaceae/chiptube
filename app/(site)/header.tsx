"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Logo } from "@/components/shell/logo";
import { AccountMenu } from "@/components/shell/account-menu";
import { Icon } from "@/components/ui/icon";
import { panelActivation } from "@/components/ui/panel-activation";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { Search } from "./search";

export function Header({ home }: { home: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [searching, setSearching] = useState(false);
  const locale = useLocale();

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
    if (searching && document.activeElement !== input.current) {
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
      if (trigger.current?.offsetWidth) setSearching(true);
      else input.current?.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", find);
    return () => document.removeEventListener("keydown", find);
  }, []);
  return (
    <header className={searching ? "top searching" : "top"}>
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
            onClick={() => setSearching(true)}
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
