"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { authApi, users, type UserProfile } from "cdk-blocks";
import { signInReturnPath } from "@/lib/auth-return";

type Problem = "sessionFailed" | "sessionExpired" | "signInFailed" | "signOutFailed";
type DeletionLabel = "delete" | "deleteAccount";

interface Session {
  user: UserProfile | null;
  loading: boolean;
  problem: Problem | null;
}

export const CurrentUser = createContext<
  | (Session & {
      signOutVersion: number;
      retry: () => void;
      refresh: () => void;
      recheckAccount: (error: unknown, deletionLabel?: DeletionLabel) => true | void;
      isCurrentAccount: () => boolean;
      signIn: (publishTarget?: string) => void;
      signOut: () => Promise<boolean>;
      profileSaved: (profile: UserProfile) => void;
    })
  | null
>(null);

const waiting: Session = { user: null, loading: true, problem: null };
const signedOut: Session = { ...waiting, loading: false };
const SIGN_IN_RECOVERY_MS = 3000;

async function readSession(): Promise<Session> {
  try {
    return { ...signedOut, user: await users.me() };
  } catch (error) {
    const expired = error && typeof error === "object" && "status" in error && error.status === 401;
    return { ...signedOut, problem: expired ? "sessionExpired" : "sessionFailed" };
  }
}

export function useAccountSession() {
  const [session, setSession] = useState(waiting);
  const [expiredDeletion, setExpiredDeletion] = useState<DeletionLabel | null>(null);
  const [signOutVersion, setSignOutVersion] = useState(0);
  const pending = useRef<symbol | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const changing = useRef(false);
  const signInTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearSignInTimer = useCallback(() => {
    if (signInTimer.current !== null) {
      clearTimeout(signInTimer.current);
      signInTimer.current = null;
    }
  }, []);
  const accountId = session.user?.id;
  const currentId = useRef(accountId);
  useLayoutEffect(() => {
    currentId.current = accountId;
  }, [accountId]);
  // 別タブでアカウントを切り替えた後に、以前のリクエストが完了することがある。
  const isCurrentAccount = useCallback(
    () => !changing.current && currentId.current === accountId,
    [accountId],
  );

  const refresh = useCallback(() => {
    if (changing.current) return;
    const request = Symbol();
    pending.current = request;
    void readSession().then((result) => {
      if (pending.current !== request) return;
      pending.current = null;
      if (result.user) setExpiredDeletion(null);
      setSession(result);
    });
  }, []);

  const resetSession = useCallback(() => {
    if (changing.current) return;
    setSession(waiting);
    refresh();
  }, [refresh]);

  const recheckAccount = useCallback(
    (error: unknown, deletionLabel?: DeletionLabel) => {
      if (!error || typeof error !== "object" || !("status" in error)) return;
      if (!isCurrentAccount()) return;
      if (error.status === 401) {
        pending.current = null;
        if (deletionLabel) setExpiredDeletion(deletionLabel);
        setSession({ ...signedOut, problem: "sessionExpired" });
        return true;
      }
      // 所有者の変更と、ユーザー名の重複などの業務上の競合を区別する。
      if (error.status === 403 || error.status === 404 || error.status === 409) refresh();
    },
    [refresh, isCurrentAccount],
  );

  useEffect(() => {
    let updates: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel === "function")
        updates = new BroadcastChannel("chiptube:account");
    } catch {
      // 保存領域が使えない場合はタブの再表示時に再取得する。
      updates = null;
    }
    channel.current = updates;
    if (updates)
      updates.onmessage = (event) => {
        if (event.data !== "signOut") return refresh();
        setSignOutVersion((version) => version + 1);
        resetSession();
      };
    const visible = () => {
      if (!document.hidden) refresh();
    };
    const leaving = () => {
      clearSignInTimer();
    };
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) {
        clearSignInTimer();
        changing.current = false;
        resetSession();
      }
    };
    window.addEventListener("pagehide", leaving);
    window.addEventListener("pageshow", restored);
    document.addEventListener("visibilitychange", visible);
    let live = true;
    queueMicrotask(() => {
      if (live) refresh();
    });
    return () => {
      live = false;
      clearSignInTimer();
      pending.current = null;
      updates?.close();
      channel.current = null;
      window.removeEventListener("pagehide", leaving);
      window.removeEventListener("pageshow", restored);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [resetSession, refresh, clearSignInTimer]);

  const signOut = async () => {
    if (!isCurrentAccount()) return false;
    clearSignInTimer();
    changing.current = true;
    setSignOutVersion((version) => version + 1);
    pending.current = null;
    setSession(waiting);
    try {
      const state = await authApi.setAuthState({ action: "signOut" });
      if (state.state !== "signedOut" || state.error) throw new Error("Sign out failed");
      setSession(signedOut);
      channel.current?.postMessage("signOut");
      return true;
    } catch {
      setSession({ ...signedOut, problem: "signOutFailed" });
      return false;
    } finally {
      changing.current = false;
    }
  };

  const signIn = async (publishTarget?: string) => {
    if (session.user || session.loading || session.problem || changing.current) return;
    changing.current = true;
    pending.current = null;
    try {
      const state = await authApi.getAuthState();
      if (state.state === "signedIn") {
        changing.current = false;
        resetSession();
        return;
      }
      const action = state.actions.find((item) => item.name === "signIn:google");
      if (
        state.state !== "signedOut" ||
        state.error ||
        !action?.url ||
        action.unavailable ||
        action.method !== "GET" ||
        action.fields.length
      )
        throw new Error("Sign in unavailable");
      const target = new URL(action.url, window.location.origin);
      target.searchParams.set(
        "redirectPath",
        signInReturnPath(new URL(window.location.href), publishTarget),
      );
      window.location.assign(target);
      clearSignInTimer();
      // 遷移が中断または未発生で同じ画面に残った場合、再ログインと再取得を再び受け付ける。
      signInTimer.current = setTimeout(() => {
        signInTimer.current = null;
        changing.current = false;
      }, SIGN_IN_RECOVERY_MS);
    } catch {
      clearSignInTimer();
      changing.current = false;
      setSession({ ...signedOut, problem: "signInFailed" });
    }
  };

  const profileSaved = (profile: UserProfile) => {
    if (!isCurrentAccount() || profile.id !== accountId) return;
    if (pending.current) refresh();
    setSession((previous) =>
      previous.user?.id === profile.id ? { ...previous, user: profile } : previous,
    );
    channel.current?.postMessage("update");
  };

  return {
    ...session,
    expiredDeletion,
    dismissExpiredDeletion: () => setExpiredDeletion(null),
    signOutVersion,
    profileSaved,
    signIn,
    signOut,
    retry() {
      if (changing.current || !session.problem) return;
      setSession({ ...waiting, problem: session.problem });
      if (!pending.current) refresh();
    },
    refresh,
    recheckAccount,
    isCurrentAccount,
  };
}

export function useCurrentUser() {
  const value = useContext(CurrentUser);
  if (!value) throw new Error("CurrentUserProvider is missing");
  return value;
}
