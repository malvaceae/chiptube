"use client";

import { createContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useLocale } from "@/hooks/use-preferences";
import { t, type MessageKey } from "@/lib/i18n";

export const Notify = createContext<(key: MessageKey, max?: number) => void>(() => {
  throw new Error("Missing notifications provider");
});

function fitFeedNotice(
  output: HTMLOutputElement,
  feed: HTMLElement,
  button: HTMLElement,
  dock: HTMLElement,
  header: HTMLElement,
) {
  output.removeAttribute("style");
  output.removeAttribute("data-feed-scroll");
  output.removeAttribute("tabindex");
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

  const frame = feed.getBoundingClientRect();
  const style = getComputedStyle(feed);
  const left = frame.left + parseFloat(style.paddingLeft);
  const right = frame.right - parseFloat(style.paddingRight);
  const leftRoom = control.left - left - gap;
  const rightRoom = right - control.right - gap;
  const width = Math.max(leftRoom, rightRoom);
  if (width < 2 * padding || bottom <= top) return;
  output.style.setProperty(
    "--feed-notice-left",
    `${leftRoom >= rightRoom ? control.left - gap - width : control.right + gap}px`,
  );
  output.style.setProperty("--feed-notice-width", `${width}px`);
  output.style.setProperty("--feed-notice-bottom", `${innerHeight - bottom}px`);
  output.style.setProperty("--feed-notice-height", `${bottom - top}px`);
  output.dataset.feedScroll = "";
  output.tabIndex = 0;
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
    let timer: ReturnType<typeof setTimeout>;
    let frame = 0;
    function schedule() {
      clearTimeout(timer);
      if (element?.matches("[data-feed-scroll]:focus, [data-feed-scroll]:hover")) return;
      timer = setTimeout(
        () => setNotice(null),
        element?.hasAttribute("data-feed-scroll") ? 8000 : 2600,
      );
    }
    function fit() {
      if (!element || !feed || !button || !(dock instanceof HTMLElement) || !header) return;
      const changedFrom = element.hasAttribute("data-feed-scroll");
      fitFeedNotice(element, feed, button, dock, header);
      if (element.hasAttribute("data-feed-scroll") !== changedFrom) schedule();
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
    window.addEventListener("scroll", queueFit, { passive: true });
    window.addEventListener("resize", queueFit);
    element.addEventListener("focusin", schedule);
    element.addEventListener("focusout", schedule);
    element.addEventListener("pointerenter", schedule);
    element.addEventListener("pointerleave", schedule);
    schedule();
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("scroll", queueFit);
      window.removeEventListener("resize", queueFit);
      element.removeEventListener("focusin", schedule);
      element.removeEventListener("focusout", schedule);
      element.removeEventListener("pointerenter", schedule);
      element.removeEventListener("pointerleave", schedule);
      element.removeAttribute("style");
      element.removeAttribute("data-feed-scroll");
      element.removeAttribute("tabindex");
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
