"use client";

import { createContext, useEffect, useState, type ReactNode } from "react";
import { useLocale } from "@/hooks/use-preferences";
import { t, type MessageKey } from "@/lib/i18n";

export const Notify = createContext<(key: MessageKey, max?: number) => void>(() => {
  throw new Error("Missing notifications provider");
});

export function Notifications({
  children,
  failedSignOut,
}: {
  children: ReactNode;
  failedSignOut: number | null;
}) {
  const [notice, setNotice] = useState<{ key: MessageKey; max?: number } | null>(null);
  const [previousFailure, setPreviousFailure] = useState<number | null>(null);
  if (failedSignOut !== previousFailure) {
    setPreviousFailure(failedSignOut);
    if (failedSignOut !== null) setNotice({ key: "signOutFailed" });
    else if (notice?.key === "signOutFailed") setNotice(null);
  }
  const locale = useLocale();
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 2600);
    return () => clearTimeout(timer);
  }, [notice]);
  return (
    <Notify value={(key, max) => setNotice({ key, max })}>
      {children}
      <div className="toastSlot">
        <output id="toast" className={notice ? "up" : undefined}>
          {notice && t(locale, notice.key).replace("{max}", String(notice.max ?? ""))}
        </output>
      </div>
    </Notify>
  );
}
