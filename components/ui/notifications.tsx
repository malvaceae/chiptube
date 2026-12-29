"use client";

import { createContext, useEffect, useState, type ReactNode } from "react";
import { useLocale } from "@/hooks/use-preferences";
import { t, type MessageKey } from "@/lib/i18n";

export const Notify = createContext<(message: MessageKey) => void>(() => {
  throw new Error("Notifications is required.");
});

export function Notifications({ children }: { children: ReactNode }) {
  const locale = useLocale();
  const [message, setMessage] = useState<MessageKey | null>(null);
  useEffect(() => {
    if (!message) return;
    const timeout = setTimeout(() => setMessage(null), 2600);
    return () => clearTimeout(timeout);
  }, [message]);
  return (
    <Notify value={setMessage}>
      {children}
      <output id="toast" className={message ? "up" : undefined}>
        {message && t(locale, message)}
      </output>
    </Notify>
  );
}
