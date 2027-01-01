"use client";

import { createContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useLocale } from "@/hooks/use-preferences";
import { t, type MessageKey } from "@/lib/i18n";

export const Notify = createContext<(key: MessageKey, max?: number) => void>(() => {
  throw new Error("Missing notifications provider");
});

function fitFeedNotice(
  output: HTMLOutputElement,
  button: HTMLElement,
  dock: HTMLElement,
  header: HTMLElement,
) {
  output.removeAttribute("style");
  output.removeAttribute("data-feed-top");
  const notice = output.getBoundingClientRect();
  const control = button.getBoundingClientRect();
  const top = header.getBoundingClientRect().bottom;
  const bottom = dock.getBoundingClientRect().top;
  if (control.bottom <= top || control.top >= bottom) return;
  if (notice.top >= control.bottom || (notice.bottom <= control.top && notice.top >= top)) return;

  const gap = 2;
  const below = bottom - control.bottom - gap;
  const above = control.top - top - gap;
  const padding = parseFloat(getComputedStyle(output).paddingTop);
  const available = Math.max(below, above);
  // ドックと操作の間に収まる場合は通知の余白だけを詰める。
  if (available >= notice.height - 2 * (padding - gap)) {
    output.style.paddingBlock = `${Math.min(padding, (available - notice.height) / 2 + padding)}px`;
    output.style.bottom = `${innerHeight - (below >= above ? bottom : control.top - gap)}px`;
    return;
  }

  output.dataset.feedTop = "";
}

export function Notifications({
  children,
  failedSignOut,
}: {
  children: ReactNode;
  failedSignOut: number | null;
}) {
  const [notice, setNotice] = useState<{ key: MessageKey; max?: number } | null>(null);
  const [previousFailure, setPreviousFailure] = useState<number | null>(null);
  const output = useRef<HTMLOutputElement>(null);
  if (failedSignOut !== previousFailure) {
    setPreviousFailure(failedSignOut);
    if (failedSignOut !== null) setNotice({ key: "signOutFailed" });
    else if (notice?.key === "signOutFailed") setNotice(null);
  }
  const locale = useLocale();
  useEffect(() => {
    const element = output.current;
    if (!notice || !element) return;
    const feed = document.querySelector<HTMLElement>(
      ".feed:has(+ .dock) > .pageControls",
    )?.parentElement;
    const button = feed?.querySelector<HTMLElement>(".pageControls button");
    const dock = feed?.nextElementSibling;
    const header = document.querySelector<HTMLElement>(".top");
    if (!feed || !button || !(dock instanceof HTMLElement) || !header) {
      const timer = setTimeout(() => setNotice(null), 2600);
      return () => clearTimeout(timer);
    }
    const timer = setTimeout(() => setNotice(null), 2600);
    let frame = 0;
    function fit() {
      if (!element || !button || !(dock instanceof HTMLElement) || !header) return;
      fitFeedNotice(element, button, dock, header);
    }
    function blockCoveredHeaderClick(event: MouseEvent) {
      if (
        (event.type !== "pointerdown" && !event.detail) ||
        !element?.hasAttribute("data-feed-top")
      )
        return;
      if (!(event.target instanceof Node) || !header?.contains(event.target)) return;
      const { left, right, top, bottom } = element.getBoundingClientRect();
      if (
        event.clientX < left ||
        event.clientX >= right ||
        event.clientY < top ||
        event.clientY >= bottom
      )
        return;
      event.preventDefault();
      event.stopPropagation();
    }
    function queueFit() {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        fit();
      });
    }
    fit();
    const observer = new ResizeObserver(queueFit);
    for (const target of [element, feed, button, dock, header]) observer.observe(target);
    window.addEventListener("scroll", fit, { passive: true });
    window.addEventListener("resize", queueFit);
    document.addEventListener("pointerdown", blockCoveredHeaderClick, true);
    document.addEventListener("click", blockCoveredHeaderClick, true);
    document.addEventListener("auxclick", blockCoveredHeaderClick, true);
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("scroll", fit);
      window.removeEventListener("resize", queueFit);
      document.removeEventListener("pointerdown", blockCoveredHeaderClick, true);
      document.removeEventListener("click", blockCoveredHeaderClick, true);
      document.removeEventListener("auxclick", blockCoveredHeaderClick, true);
      element.removeAttribute("style");
      element.removeAttribute("data-feed-top");
    };
  }, [notice]);
  return (
    <Notify value={(key, max) => setNotice({ key, max })}>
      {children}
      <output ref={output} id="toast" className={notice ? "up" : undefined}>
        {notice && t(locale, notice.key).replace("{max}", String(notice.max ?? ""))}
      </output>
    </Notify>
  );
}
