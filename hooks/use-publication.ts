"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { tunes } from "cdk-blocks";
import { publish, UnknownPublication } from "@/lib/publication";
import { UPLOAD_ID_PATTERN } from "@/lib/validation/schemas";
import { t } from "@/lib/i18n";
import { useCurrentUser } from "./use-current-user";
import { useLocale } from "@/hooks/use-preferences";

// 署名や作品データは保存しない。ストレージを利用できない場合もタブ内の画面遷移では受付を失わない。
const reservations = new Map<string, string | null>();
function pending(accountId: string) {
  if (reservations.has(accountId)) return reservations.get(accountId) ?? null;
  try {
    const id = sessionStorage.getItem("chiptube:publication:" + accountId);
    return id && UPLOAD_ID_PATTERN.test(id) ? id : null;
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
    const key = "chiptube:publication:" + accountId;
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

type Phase = "idle" | "sending" | "committing" | "unknown" | "complete";

export function usePublication(accountId: string) {
  const { recheckAccount } = useCurrentUser();
  const locale = useLocale();
  const active = useRef<AbortController | null>(null);
  const [phase, displayPhase] = useState<Phase>(() => (pending(accountId) ? "unknown" : "idle"));
  const current = useRef(phase);
  const [failed, setFailed] = useState(false);

  function setPhase(next: Phase) {
    // PUT直後は再描画前でも確定要求の取消や再送を許さない。
    current.current = next;
    displayPhase(next);
  }

  useLayoutEffect(() => {
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [accountId]);

  function cancel() {
    if (current.current !== "sending" && current.current !== "idle") return false;
    active.current?.abort();
    active.current = null;
    setPhase("idle");
    setFailed(false);
    return true;
  }

  async function send(...input: [] | [file: Blob, fields: Parameters<typeof publish>[3]]) {
    if (active.current || current.current !== (input.length ? "idle" : "unknown")) return;
    const previous = pending(accountId);
    if (previous && input.length) {
      setPhase("unknown");
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setFailed(false);
    let checking = !!previous;
    try {
      if (previous) {
        setPhase("committing");
        const result = await tunes.cancelUpload(accountId, previous);
        signal.throwIfAborted();
        checking = false;
        if (!result.id) throw new Error(t(locale, "uploadNotSaved"));
      } else {
        if (!input.length) throw new Error(t(locale, "uploadNotSaved"));
        const [file, fields] = input;
        setPhase("sending");
        await publish(tunes, accountId, file, fields, signal, (uploadId) => {
          remember(accountId, uploadId);
          setPhase("committing");
        });
      }
      if (!signal.aborted) {
        remember(accountId, null);
        active.current = null;
        setPhase("complete");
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
    memoryOnly: !!reservations.get(accountId),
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
