"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Logo } from "@/components/shell/logo";
import { AccountMenu } from "@/components/shell/account-menu";
import { Icon } from "@/components/ui/icon";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { Search } from "./search";

function watchLogo(frame: HTMLDivElement) {
  const logo = frame.querySelector<HTMLElement>(".logo")!;
  const text = logo.querySelector("span")!;
  const nav = frame.querySelector("nav")!;
  const end = frame.querySelector<HTMLElement>(".end")!;
  function fit() {
    if (!logo.offsetWidth) return;
    const style = getComputedStyle(frame);
    const room =
      frame.getBoundingClientRect().width -
      parseFloat(style.paddingLeft) -
      parseFloat(style.paddingRight) -
      2 * parseFloat(style.columnGap);
    const fits = () =>
      logo.getBoundingClientRect().width +
        nav.getBoundingClientRect().width +
        end.getBoundingClientRect().width <=
      room;
    logo.classList.remove("mark");
    frame.removeAttribute("data-compact");
    if (fits()) return;
    frame.setAttribute("data-compact", "");
    if (!fits()) logo.classList.add("mark");
  }
  const observer = new ResizeObserver(fit);
  for (const node of [frame, text, nav, end]) observer.observe(node);
  fit();
  return () => observer.disconnect();
}

export function Header({ home }: { home: boolean }) {
  const frame = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [searching, setSearching] = useState(false);
  const locale = useLocale();

  useLayoutEffect(() => watchLogo(frame.current!), []);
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
      <div className="frame line" ref={frame}>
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
