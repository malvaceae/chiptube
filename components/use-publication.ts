"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { tunes } from "cdk-blocks";
import { publish, UnknownPublication } from "@/lib/publication";
import { t } from "@/lib/i18n";
import { useLocale } from "./use-preferences";

export function usePublication(accountId: string | undefined) {
  const router = useRouter();
  const locale = useLocale();
  const active = useRef<AbortController | null>(null);
  const [phase, setPhase] = useState<"idle" | "sending" | "committing" | "unknown">("idle");
  const unknown = useRef<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [owner, setOwner] = useState(accountId);
  if (owner !== accountId) {
    setOwner(accountId);
    setPhase("idle");
    setError(null);
  }
  useLayoutEffect(() => {
    unknown.current = null;
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [accountId]);

  function cancel() {
    if (phase === "committing" || phase === "unknown") return false;
    active.current?.abort();
    active.current = null;
    setPhase("idle");
    setError(null);
    return true;
  }

  async function send(file?: Blob, fields?: Parameters<typeof publish>[3]) {
    if (!accountId || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setError(null);
    try {
      let id: string;
      if (unknown.current) {
        setPhase("committing");
        const result = await tunes.cancelUpload(unknown.current);
        signal.throwIfAborted();
        unknown.current = null;
        if (!result.id) throw new Error(t(locale, "uploadNotSaved"));
        id = result.id;
      } else {
        if (!file || !fields) throw new Error(t(locale, "uploadNotSaved"));
        setPhase("sending");
        id = await publish(tunes, accountId, file, fields, signal, () => setPhase("committing"));
      }
      if (!signal.aborted) router.push(`/tunes/${id}`);
    } catch (error) {
      if (signal.aborted) return;
      active.current = null;
      if (error instanceof UnknownPublication) unknown.current = error.uploadId;
      setPhase(unknown.current ? "unknown" : "idle");
      setError(
        unknown.current
          ? t(locale, "uploadUnknown")
          : error instanceof Error
            ? error.message
            : t(locale, "uploadNotSaved"),
      );
    }
  }

  return {
    phase,
    locked: phase !== "idle",
    busy: phase === "sending" || phase === "committing",
    error,
    cancel,
    send,
  };
}
