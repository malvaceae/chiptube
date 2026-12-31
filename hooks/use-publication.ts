"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { tunes } from "cdk-blocks";
import { preventRepeatPress, publish, UnknownPublication } from "@/lib/publication";
import { UPLOAD_ID_PATTERN } from "@/lib/validation/schemas";
import { t } from "@/lib/i18n";
import { useCurrentUser } from "./use-current-user";
import { useLocale } from "@/hooks/use-preferences";

// 署名や作品データは保存しない。ストレージを利用できない場合もタブ内の画面遷移では受付を失わない。
const reservations = new Map<string, string | null>();
const publishedListeners = new Set<(accountId: string) => void>();

export function onTunePublished(listener: (accountId: string) => void) {
  publishedListeners.add(listener);
  return () => {
    publishedListeners.delete(listener);
  };
}
function notifyPublished(accountId: string) {
  for (const listener of publishedListeners) listener(accountId);
}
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

export function usePublicationDraft() {
  const { user, problem } = useCurrentUser();
  const [draftOwner, setDraftOwner] = useState<string>();
  // 通信失敗とその再試行だけで未送信の入力を保つ。ログアウトや失効では引き継がない。
  const accountId = user?.deleting ? undefined : user?.id;
  if (problem === "sessionFailed") return { accountId: draftOwner, setDraftOwner };
  return { accountId, setDraftOwner };
}

export function usePublicationExit(
  edited: boolean,
  busy: boolean,
  studio: boolean,
  onDismiss: () => void,
) {
  const [exit, setExit] = useState<{ destination?: string; onDiscard?: () => void } | null>(null);
  const [leaving, setLeaving] = useState(false);
  useLayoutEffect(() => {
    if (leaving || (!edited && !busy)) return;
    // 履歴を増やさず、破棄が確定したときだけ元の移動先へ進む。
    function traverse(event: NavigateEvent) {
      const entry = window.navigation.currentEntry;
      if (
        !entry ||
        event.navigationType !== "traverse" ||
        !event.destination.sameDocument ||
        !event.cancelable
      )
        return;
      event.preventDefault();
      const destination = event.destination.key;
      if (!busy && destination && destination !== entry.key)
        setExit((current) => current ?? { destination });
    }
    // メモリにだけ残った受付IDの警告とは別に解除する。
    const warn = (event: BeforeUnloadEvent) => warnBeforeLeaving(event);
    window.addEventListener("beforeunload", warn);
    window.navigation?.addEventListener("navigate", traverse);
    return () => {
      window.removeEventListener("beforeunload", warn);
      window.navigation?.removeEventListener("navigate", traverse);
    };
  }, [edited, busy, leaving]);

  return {
    dismiss: () => {
      if (busy || leaving) return;
      if (edited) setExit({});
      else onDismiss();
    },
    confirm: (onDiscard: () => void) => {
      if (busy || leaving) return;
      if (edited) setExit((current) => current ?? { onDiscard });
      else onDiscard();
    },
    confirming: !!exit,
    leaving,
    resume: () => setExit(null),
    discard: (event: React.MouseEvent) => {
      if (!exit || leaving) return;
      preventRepeatPress(event.nativeEvent);
      // 親と同時に閉じると投稿の起点にフォーカスが戻らない。
      flushSync(() => setExit(null));
      setLeaving(true);
      // Studio内の履歴移動では画面が残るので、投稿パネルも明示的に閉じる。
      if (!exit.destination || studio) onDismiss();
      if (exit.onDiscard) {
        exit.onDiscard();
        return;
      }
      // 取り消した「進む」を相対位置でやり直すと移動しない場合がある。
      if (exit.destination) {
        const { finished } = window.navigation.traverseTo(exit.destination);
        void finished?.catch(() => setLeaving(false));
      }
    },
  };
}

export function usePublication(accountId: string) {
  const { user, isCurrentAccount, recheckAccount } = useCurrentUser();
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
    if (user?.id !== accountId || !isCurrentAccount()) return;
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
        notifyPublished(accountId);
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
      // 結果不明のときはサーバー側で作成済みの可能性があるため、一覧も再取得する。
      if (unresolved) notifyPublished(accountId);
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
