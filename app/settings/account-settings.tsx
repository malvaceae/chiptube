"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { tunes, users, type TuneListItem } from "cdk-blocks";
import { usePages } from "@/components/tunes/use-pages";
import {
  TuneFields,
  initialTuneFields,
  tuneInput,
  type TuneFormValue,
} from "@/components/tunes/tune-fields";
import { TuneCard } from "@/components/tunes/tune-card";
import { useCurrentUser } from "@/components/shell/current-user";
import { useLocale } from "@/components/shell/preferences";
import { DeleteButton } from "@/components/ui/delete-button";
import { formatDurationMs, formatDate, formatCount } from "@/lib/format";
import { finishRemoval } from "@/lib/removal";
import { t, type MessageKey } from "@/lib/i18n";
import {
  MAX_BIO_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  updateTuneInputSchema,
  MAX_USERNAME_LENGTH,
  type ProfileChanges,
} from "@/lib/validation/schemas";

type SettingsTab = "tunes" | "likes" | "profile";

type EditingTune = TuneFormValue & { id: string };

export function SettingsPanel({ initialTab = "tunes" }: { initialTab?: SettingsTab }) {
  const session = useCurrentUser();
  return <AccountSettings key={session.user?.id} tab={initialTab} session={session} />;
}

function AccountSettings({
  tab,
  session,
}: {
  tab: SettingsTab;
  session: ReturnType<typeof useCurrentUser>;
}) {
  const router = useRouter();
  const { user, loading, problem, profileSaved, signIn, signOut } = session;
  const locale = useLocale();

  const enabled = Boolean(user && !user.deleting);
  const owned = usePages<TuneListItem>(
    null,
    (cursor) => users.listMyTunes(user!.id, { cursor }),
    enabled,
  );
  const liked = usePages<TuneListItem>(
    null,
    (cursor) => users.listMyLikes(user!.id, { cursor }),
    enabled,
  );
  const { items: myTunes, update: setMyTunes } = owned;
  const { items: myLikes } = liked;

  const [editing, setEditing] = useState<EditingTune | null>(null);
  const [tuneFeedback, setTuneFeedback] = useState<MessageKey | null>(null);
  const [tuneSaving, setTuneSaving] = useState(false);

  const [changes, setChanges] = useState<ProfileChanges>({});
  const editField = (name: keyof ProfileChanges, value: string) => {
    setProfileMessage(null);
    setChanges((previous) => {
      const next = { ...previous, [name]: value };
      if (value === user?.[name]) delete next[name];
      return next;
    });
  };
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileMessage, setProfileMessage] = useState<MessageKey | null>(null);
  const [profileError, setProfileError] = useState<MessageKey | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<string[]>([]);
  const [removalError, setRemovalError] = useState(false);
  const [removalRevision, setRemovalRevision] = useState(0);
  const [deletingAccount, setDeletingAccount] = useState(false);

  useEffect(() => {
    if (!user || user.deleting) return;
    let active = true;
    users.pendingRemovals(user.id).then(
      (ids) => {
        if (active) {
          setPendingRemoval(ids);
          setRemovalError(false);
        }
      },
      () => {
        if (active) setRemovalError(true);
      },
    );
    return () => {
      active = false;
    };
  }, [user, removalRevision]);

  const handleSaveTune = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;

    setTuneSaving(true);
    setTuneFeedback(null);
    try {
      const input = updateTuneInputSchema.safeParse({ id: editing.id, ...tuneInput(editing) });
      if (!input.success) {
        setTuneFeedback(
          input.error.issues[0].path[0] === "tags" ? "checkTuneTags" : "checkTuneTitle",
        );
        return;
      }
      const updated = await tunes.update(input.data);
      setMyTunes((list) => list.map((item) => (item.id === updated.id ? updated : item)));
      liked.reload();
      setEditing(null);
      setTuneFeedback("tuneUpdated");
    } catch {
      setTuneFeedback("updateFailed");
    } finally {
      setTuneSaving(false);
    }
  };

  const handleDeleteTune = async (tuneId: string) => {
    setTuneFeedback(null);
    try {
      const done = await finishRemoval(() => tunes.remove(tuneId));
      if (!done) setTuneFeedback("removalPending");
      setMyTunes((prev) => prev.filter((item) => item.id !== tuneId));
      liked.reload();
      if (editing?.id === tuneId) setEditing(null);
    } catch {
      setTuneFeedback("deleteFailed");
    } finally {
      setRemovalRevision((value) => value + 1);
    }
  };

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setProfileSaving(true);
    setProfileMessage(null);
    setProfileError(null);
    try {
      const updated = await users.updateProfile(user.id, changes);
      profileSaved(updated);
      setChanges({});
      setProfileMessage("profileSaved");
      router.refresh();
    } catch {
      setProfileError("updateFailed");
    } finally {
      setProfileSaving(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (!user) {
      return;
    }
    setDeletingAccount(true);
    setProfileError(null);
    try {
      if (!(await finishRemoval(() => users.deleteAccount(user.id)))) {
        setDeletingAccount(false);
        setProfileError("removalPending");
        return;
      }
      if (await signOut()) router.replace("/");
    } catch {
      setProfileError("deleteFailed");
      setDeletingAccount(false);
    }
  };

  const headerBlock = (
    <div className="space-y-1">
      <h1 className="text-xl font-semibold tracking-tight text-text">
        {t(locale, "settingsHeading")}
      </h1>
    </div>
  );

  if (loading) {
    return (
      <div className="space-y-6">
        {headerBlock}
        <div className="rounded-panel border border-border bg-surface p-6 text-sm text-text-muted">
          {t(locale, "loading")}
        </div>
      </div>
    );
  }

  if (user?.deleting) {
    return (
      <div className="space-y-4">
        {headerBlock}
        <output>{t(locale, profileError ?? "removalPending")}</output>
        <button
          type="button"
          disabled={deletingAccount}
          onClick={() => void handleDeleteAccount()}
          className="button button-danger"
        >
          {t(locale, "resumeRemoval")}
        </button>
      </div>
    );
  }
  if (problem) return <output>{t(locale, problem)}</output>;
  if (!user) {
    return (
      <div className="space-y-6">
        {headerBlock}
        <div className="rounded-panel border border-border bg-surface p-8 text-center">
          <p className="text-xs font-semibold tracking-wider text-accent">
            {t(locale, "signInRequired")}
          </p>
          <p className="mt-2 text-sm text-text">{t(locale, "signInToSettings")}</p>
          <button type="button" onClick={signIn} className="button button-primary mt-5">
            {t(locale, "signIn")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {headerBlock}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 rounded-control border border-border bg-surface p-1">
          {(
            [
              { id: "tunes", label: `${t(locale, "tabMyTunes")} (${owned.total ?? "…"})` },
              { id: "likes", label: `${t(locale, "tabLikes")} (${liked.total ?? "…"})` },
              { id: "profile", label: t(locale, "tabProfile") },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() =>
                router.replace("/settings?tab=" + item.id, {
                  scroll: false,
                })
              }
              className="button button-compact button-quiet"
              aria-pressed={tab === item.id}
            >
              {item.label}
            </button>
          ))}
        </div>

        <Link href={`/users/${encodeURIComponent(user.username)}`} className="button">
          @{user.username} ↗
        </Link>
      </div>

      {tab === "tunes" && (
        <section className="space-y-4">
          {removalError && (
            <button
              type="button"
              onClick={() => setRemovalRevision((n) => n + 1)}
              className="button button-danger"
            >
              {t(locale, "removalFailure")} {t(locale, "tryAgain")}
            </button>
          )}
          {pendingRemoval.length > 0 && (
            <div className="space-x-2 text-xs">
              <output>{t(locale, "removalPending")}</output>
              <button
                type="button"
                onClick={() => void handleDeleteTune(pendingRemoval[0])}
                className="button button-danger"
              >
                {t(locale, "resumeRemoval")}
              </button>
            </div>
          )}
          {tuneFeedback &&
            (tuneFeedback === "tuneUpdated" ? (
              <output className="text-sm text-success">{t(locale, tuneFeedback)}</output>
            ) : (
              <p role="alert" className="text-sm text-danger">
                {t(locale, tuneFeedback)}
              </p>
            ))}

          {editing && (
            <form
              onSubmit={(e) => void handleSaveTune(e)}
              className="space-y-3 rounded-panel border border-accent/60 bg-surface p-4 sm:p-5"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-text">{t(locale, "editTuneHeading")}</h2>
                <button
                  type="button"
                  disabled={tuneSaving}
                  onClick={() => setEditing(null)}
                  className="button button-quiet"
                >
                  {t(locale, "cancel")}
                </button>
              </div>

              <TuneFields
                value={editing}
                onChange={(next) => setEditing({ ...next, id: editing.id })}
                disabled={tuneSaving}
              />
              <div className="flex justify-end gap-2 pt-1">
                <button type="submit" disabled={tuneSaving} className="button button-primary">
                  {tuneSaving ? t(locale, "saving") : t(locale, "saveChanges")}
                </button>
              </div>
            </form>
          )}

          {owned.loading ? (
            <div className="rounded-panel border border-border bg-surface p-6 text-xs text-text-muted">
              {t(locale, "loadingTunes")}
            </div>
          ) : owned.failed ? null : myTunes.length === 0 ? (
            <div className="rounded-panel border border-border bg-surface p-8 text-center">
              <p className="text-sm text-text">{t(locale, "noUploadedTunes")}</p>
              <Link href="/upload" className="button button-primary mt-4">
                {t(locale, "uploadMidiCta")}
              </Link>
            </div>
          ) : (
            <div className="divide-y divide-border rounded-panel border border-border bg-surface">
              {myTunes.map((tune) => (
                <div
                  key={tune.id}
                  className="flex flex-wrap items-center justify-between gap-3 p-4"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <Link
                        href={`/tunes/${tune.id}`}
                        className="truncate text-sm font-semibold text-text hover:text-accent"
                      >
                        {tune.title}
                      </Link>
                      <span
                        className={`rounded-control border px-1.5 py-0.5 font-mono text-xs uppercase ${
                          tune.status === "published"
                            ? "border-success/50 bg-canvas text-success"
                            : "border-warning/50 bg-canvas text-warning"
                        }`}
                      >
                        {tune.status === "published"
                          ? t(locale, "visibilityPublic")
                          : t(locale, "visibilityDraftShort")}
                      </span>
                    </div>
                    <p className="font-mono text-xs text-text-muted">
                      {formatDurationMs(tune.durationMs)} · {tune.bpm} BPM ·{" "}
                      {formatCount(tune.playCount, locale, "play")} ·{" "}
                      {formatCount(tune.likeCount, locale, "like")} ·{" "}
                      {formatDate(tune.createdAt, locale)}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setTuneFeedback(null);
                        setEditing({ id: tune.id, ...initialTuneFields(tune) });
                      }}
                      className="button"
                    >
                      {t(locale, "edit")}
                    </button>
                    <DeleteButton
                      locale={locale}
                      subject={tune.title}
                      prompt={t(locale, "confirmDeleteTune")}
                      onDelete={() => handleDeleteTune(tune.id)}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
          {owned.controls}
        </section>
      )}

      {tab === "likes" && (
        <section>
          {liked.loading ? (
            <p>{t(locale, "loadingTunes")}</p>
          ) : liked.failed ? null : myLikes.length === 0 ? (
            <div className="rounded-panel border border-border bg-surface p-8 text-center text-sm text-text-muted">
              {t(locale, "noLikedTunes")}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {myLikes.map((tune) => (
                <TuneCard key={tune.id} tune={tune} />
              ))}
            </div>
          )}
          {liked.controls}
        </section>
      )}

      {tab === "profile" && (
        <div className="space-y-6">
          <form
            onSubmit={(e) => void handleSaveProfile(e)}
            className="space-y-4 rounded-panel border border-border bg-surface p-5"
          >
            <h2 className="text-sm font-semibold text-text">{t(locale, "publicProfileHeading")}</h2>

            <div>
              <label htmlFor="profile-username" className="block text-xs font-semibold text-text">
                {t(locale, "fieldUsername")}
              </label>
              <input
                id="profile-username"
                type="text"
                required
                maxLength={MAX_USERNAME_LENGTH}
                value={changes.username ?? user.username}
                disabled={profileSaving}
                onChange={(e) => editField("username", e.target.value)}
                className="field mt-1.5 w-full"
              />
              <p className="mt-1 text-xs text-text-muted">{t(locale, "usernameHelp")}</p>
            </div>

            <div>
              <label
                htmlFor="profile-display-name"
                className="block text-xs font-semibold text-text"
              >
                {t(locale, "fieldDisplayName")}
              </label>
              <input
                id="profile-display-name"
                type="text"
                required
                maxLength={MAX_DISPLAY_NAME_LENGTH}
                value={changes.displayName ?? user.displayName}
                disabled={profileSaving}
                onChange={(e) => editField("displayName", e.target.value)}
                className="field mt-1.5 w-full"
              />
            </div>

            <div>
              <label htmlFor="profile-bio" className="block text-xs font-semibold text-text">
                {t(locale, "fieldBio")}
              </label>
              <textarea
                id="profile-bio"
                rows={3}
                maxLength={MAX_BIO_LENGTH}
                value={changes.bio ?? user.bio}
                disabled={profileSaving}
                onChange={(e) => editField("bio", e.target.value)}
                placeholder={t(locale, "bioPlaceholder")}
                className="field mt-1.5 w-full"
              />
            </div>

            {profileMessage && (
              <output className="text-sm text-success">{t(locale, profileMessage)}</output>
            )}
            {profileError && (
              <p role="alert" className="text-xs text-danger">
                {t(locale, profileError)}
              </p>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={profileSaving || Object.keys(changes).length === 0}
                className="button button-primary"
              >
                {profileSaving ? t(locale, "saving") : t(locale, "saveProfile")}
              </button>
            </div>
          </form>

          <section className="rounded-panel border border-danger/40 bg-surface p-5">
            <h2 className="text-sm font-semibold text-danger">{t(locale, "dangerZoneHeading")}</h2>
            <p className="mt-1 text-xs text-text-muted">{t(locale, "dangerZoneDesc")}</p>
            <div className="mt-4">
              <DeleteButton
                locale={locale}
                label={t(locale, "deleteAccount")}
                subject={`@${user.username}`}
                prompt={t(locale, "confirmDeleteAccount")}
                onDelete={handleDeleteAccount}
              />
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
