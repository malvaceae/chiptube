"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { tunes } from "cdk-blocks";
import { publish, UnknownPublication } from "@/lib/publication";
import { t } from "@/lib/i18n";
import { useCurrentUser } from "./use-current-user";
import { useLocale } from "@/hooks/use-preferences";

// 署名や作品データは保存しない。ストレージを利用できない場合もタブ内の画面遷移では受付を失わない。
const reservations = new Map<string, string | null>();
function pending(accountId?: string) {
  if (!accountId) return null;
  if (reservations.has(accountId)) return reservations.get(accountId) ?? null;
  try {
    const id = sessionStorage.getItem("chiptube-publication:" + accountId);
    return id && /^[a-zA-Z0-9_-]{8,64}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}
function warnBeforeLeaving(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = true;
}

function remember(accountId: string, id: string | null) {
  reservations.set(accountId, id);
  try {
    const key = "chiptube-publication:" + accountId;
    if (id) sessionStorage.setItem(key, id);
    else sessionStorage.removeItem(key);
    reservations.delete(accountId);
  } catch {
    // 受付IDはメモリにだけ残る。破棄を防ぐため画面遷移後も離脱を警告する。
  }
  if ([...reservations.values()].some(Boolean))
    window.addEventListener("beforeunload", warnBeforeLeaving);
  else window.removeEventListener("beforeunload", warnBeforeLeaving);
}

export function usePublication(accountId: string | undefined) {
  const router = useRouter();
  const { recheckAccount } = useCurrentUser();
  const locale = useLocale();
  const active = useRef<AbortController | null>(null);
  const [phase, setPhase] = useState<"idle" | "sending" | "committing" | "unknown">(() =>
    pending(accountId) ? "unknown" : "idle",
  );
  const [failed, setFailed] = useState(false);
  const [owner, setOwner] = useState(accountId);
  if (owner !== accountId) {
    setOwner(accountId);
    setPhase(pending(accountId) ? "unknown" : "idle");
    setFailed(false);
  }
  useLayoutEffect(() => {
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
    setFailed(false);
    return true;
  }

  async function send(file?: Blob, fields?: Parameters<typeof publish>[3]) {
    if (!accountId || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setFailed(false);
    const previous = pending(accountId);
    let checking = !!previous;
    try {
      let id: string;
      if (previous) {
        setPhase("committing");
        const result = await tunes.cancelUpload(accountId, previous);
        signal.throwIfAborted();
        checking = false;
        if (!result.id) throw new Error(t(locale, "uploadNotSaved"));
        id = result.id;
      } else {
        if (!file || !fields) throw new Error(t(locale, "uploadNotSaved"));
        setPhase("sending");
        id = await publish(tunes, accountId, file, fields, signal, (uploadId) => {
          remember(accountId, uploadId);
          setPhase("committing");
        });
      }
      if (!signal.aborted) {
        remember(accountId, null);
        router.push(`/tunes/${id}`);
      }
    } catch (error) {
      if (signal.aborted) return;
      active.current = null;
      recheckAccount(error instanceof UnknownPublication ? error.cause : error);
      if (error instanceof UnknownPublication) remember(accountId, error.uploadId);
      else if (!checking) remember(accountId, null);
      const unresolved = pending(accountId);
      setPhase(unresolved ? "unknown" : "idle");
      setFailed(!unresolved);
    }
  }

  return {
    phase,
    memoryOnly: !!accountId && !!reservations.get(accountId),
    locked: phase !== "idle",
    busy: phase === "sending" || phase === "committing",
    error:
      phase === "unknown"
        ? t(locale, "uploadUnknown")
        : failed
          ? t(locale, "uploadNotSaved")
          : null,
    cancel,
    send,
  };
}
