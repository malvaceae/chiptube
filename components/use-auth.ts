"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { getAuthStateSnapshot, submitAuthAction, subscribeAuthState } from "aws-cdk-blocks/ui";
import { authApi, users } from "cdk-blocks";
import type { UserProfile } from "cdk-blocks";

const subscribe = (cb: () => void) => subscribeAuthState(authApi, cb);
const getSnapshot = () => getAuthStateSnapshot(authApi);
const getServerSnapshot = () => null;

export function useAuthState() {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

interface LoadedProfile {
  authUserId: string;
  profile: UserProfile | null;
}

export function useCurrentUser(): {
  authState: ReturnType<typeof useAuthState>;
  user: UserProfile | null;
  loading: boolean;
  signIn: () => void;
  signOut: () => Promise<void>;
} {
  const authState = useAuthState();
  const [loaded, setLoaded] = useState<LoadedProfile | null>(null);

  const isSignedIn = authState?.state === "signedIn";
  const authUserId = authState?.user?.userId ?? null;

  useEffect(() => {
    if (!isSignedIn || !authUserId) return;

    let cancelled = false;
    users
      .me()
      .then((profile) => {
        if (!cancelled) {
          setLoaded({ authUserId, profile });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoaded({ authUserId, profile: null });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isSignedIn, authUserId]);

  const user =
    isSignedIn && authUserId && loaded?.authUserId === authUserId ? loaded.profile : null;
  const profileLoading = Boolean(isSignedIn && authUserId && loaded?.authUserId !== authUserId);

  const signIn = () => {
    const actions = authState?.actions ?? [];
    const action = actions.find((a) => a.name === "signIn:google") ?? actions[0];
    if (!action?.url) return;

    const method = (action.method ?? "GET").toUpperCase();
    if (method === "GET" && action.fields.length === 0) {
      window.location.assign(action.url);
      return;
    }

    const form = document.createElement("form");
    form.method = method;
    form.action = action.url;
    for (const field of action.fields) {
      const input = document.createElement("input");
      input.type = "hidden";
      input.name = field.name;
      input.value = field.defaultValue ?? "";
      form.appendChild(input);
    }
    document.body.appendChild(form);
    form.submit();
  };

  const signOut = async () => {
    await submitAuthAction(authApi, { action: "signOut" });
    setLoaded(null);
  };

  return {
    authState,
    user,
    loading: authState === null || profileLoading,
    signIn,
    signOut,
  };
}
