"use client";

import { createContext, useEffect, useState, type ReactNode } from "react";
import { useLocale } from "@/hooks/use-preferences";
import { t, type MessageKey } from "@/lib/i18n";

export const Notify = createContext<(key: MessageKey) => void>(() => {
  throw new Error("Missing notifications provider");
});

export function Notifications({ children }: { children: ReactNode }) {
  const [notice, setNotice] = useState<{ key: MessageKey } | null>(null);
  const locale = useLocale();
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 2600);
    return () => clearTimeout(timer);
  }, [notice]);
  return (
    <Notify value={(key) => setNotice({ key })}>
      {children}
      <output id="toast" className={notice ? "up" : undefined}>
        {notice && t(locale, notice.key)}
      </output>
    </Notify>
  );
}
