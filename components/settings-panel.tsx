"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { tunes, users, type TuneListItem } from "cdk-blocks";
import { usePages } from "@/components/use-pages";
import { TuneCard } from "@/components/tune-card";
import { useCurrentUser } from "@/components/use-auth";
import { useLocale } from "@/components/use-preferences";
import { formatDurationMs, formatRelativeDate } from "@/lib/format";
import { finishRemoval } from "@/lib/removal";
import { t } from "@/lib/i18n";
import {
  MAX_BIO_LENGTH,
  MAX_DESCRIPTION_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  MAX_TAGS_PER_TUNE,
  splitTags,
  updateTuneInputSchema,
  MAX_TITLE_LENGTH,
  MAX_USERNAME_LENGTH,
  type TuneStatus,
} from "@/lib/validation/schemas";

type SettingsTab = "tunes" | "likes" | "profile";

interface EditingTune {
  id: string;
  title: string;
  description: string;
  tagsInput: string;
  status: TuneStatus;
}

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
  const { authState, user, loading, signIn, signOut } = session;
  const locale = useLocale();

  const enabled = Boolean(user && !user.deleting);
  const owned = usePages<TuneListItem>(null, (cursor) => users.listMyTunes({ cursor }), enabled);
  const liked = usePages<TuneListItem>(null, (cursor) => users.listMyLikes({ cursor }), enabled);
  const { items: myTunes, update: setMyTunes } = owned;
  const { items: myLikes, update: setMyLikes } = liked;

  const [editing, setEditing] = useState<EditingTune | null>(null);
  const [tuneFeedback, setTuneFeedback] = useState<string | null>(null);
  const [tuneSaving, setTuneSaving] = useState(false);

  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [bio, setBio] = useState("");
  const [profileInitializedFor, setProfileInitializedFor] = useState<string | null>(null);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileMessage, setProfileMessage] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<string[]>([]);
  const [removalError, setRemovalError] = useState(false);
  const [removalRevision, setRemovalRevision] = useState(0);
  const [deletingAccount, setDeletingAccount] = useState(false);

  if (user && profileInitializedFor !== user.id) {
    setProfileInitializedFor(user.id);
    setUsername(user.username);
    setDisplayName(user.displayName);
    setBio(user.bio);
  }

  useEffect(() => {
    if (!user || user.deleting) return;
    let active = true;
    users.pendingRemovals().then(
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
      const input = updateTuneInputSchema.safeParse({
        id: editing.id,
        title: editing.title,
        description: editing.description,
        tags: splitTags(editing.tagsInput),
        status: editing.status,
      });
      if (!input.success) {
        setTuneFeedback(
          t(
            locale,
            input.error.issues[0].path[0] === "tags" ? "studioCheckTags" : "studioCheckTitle",
          ),
        );
        return;
      }
      const updated = await tunes.update(input.data);
      setMyTunes((list) => list.map((item) => (item.id === updated.id ? updated : item)));
      setMyLikes((list) =>
        list.flatMap((item) =>
          item.id === updated.id ? (updated.status === "published" ? [updated] : []) : [item],
        ),
      );
      setEditing(null);
      setTuneFeedback(t(locale, "tuneUpdated"));
    } catch (err: unknown) {
      setTuneFeedback(err instanceof Error ? err.message : "Failed to update tune.");
    } finally {
      setTuneSaving(false);
    }
  };

  const handleDeleteTune = async (tuneId: string, resume = false) => {
    if (!resume && !window.confirm(t(locale, "confirmDeleteTune"))) return;
    setTuneFeedback(null);
    try {
      const done = await finishRemoval(() => tunes.remove(tuneId));
      if (!done) setTuneFeedback(t(locale, "removalPending"));
      setMyTunes((prev) => prev.filter((item) => item.id !== tuneId));
      setMyLikes((prev) => prev.filter((item) => item.id !== tuneId));
      if (editing?.id === tuneId) setEditing(null);
    } catch (err: unknown) {
      setTuneFeedback(err instanceof Error ? err.message : "Failed to delete tune.");
    } finally {
      setRemovalRevision((value) => value + 1);
    }
  };

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setProfileSaving(true);
    setProfileMessage(null);
    setProfileError(null);
    try {
      const updated = await users.updateProfile({
        username: username.trim().toLowerCase(),
        displayName: displayName.trim(),
        bio: bio.trim(),
      });
      setUsername(updated.username);
      setDisplayName(updated.displayName);
      setBio(updated.bio);
      setProfileMessage(t(locale, "profileSaved"));
      router.refresh();
    } catch (err: unknown) {
      setProfileError(err instanceof Error ? err.message : "Failed to save profile.");
    } finally {
      setProfileSaving(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (!user || (!user.deleting && !window.confirm(t(locale, "confirmDeleteAccount")))) {
      return;
    }
    setDeletingAccount(true);
    setProfileError(null);
    try {
      if (!(await finishRemoval(() => users.deleteAccount(user.id)))) {
        setDeletingAccount(false);
        setProfileError(t(locale, "removalPending"));
        return;
      }
      await signOut();
      router.push("/");
    } catch (err: unknown) {
      setProfileError(err instanceof Error ? err.message : "Failed to delete account.");
      setDeletingAccount(false);
    }
  };

  const headerBlock = (
    <div className="space-y-1">
      <p className="font-accent text-xs tracking-wider text-accent">SETTINGS</p>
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
        <output>{profileError ?? t(locale, "removalPending")}</output>
        <button
          type="button"
          disabled={deletingAccount}
          onClick={() => void handleDeleteAccount()}
          className="text-sm text-danger"
        >
          {t(locale, "resumeRemoval")}
        </button>
      </div>
    );
  }
  if (authState?.state !== "signedIn" || !user) {
    return (
      <div className="space-y-6">
        {headerBlock}
        <div className="rounded-panel border border-border bg-surface p-8 text-center">
          <p className="font-accent text-xs tracking-wider text-accent">
            {t(locale, "signInRequired")}
          </p>
          <p className="mt-2 text-sm text-text">{t(locale, "signInToSettings")}</p>
          <button
            type="button"
            onClick={signIn}
            className="mt-5 cursor-pointer rounded-control bg-accent px-4 py-2 text-xs font-semibold text-accent-foreground transition-opacity hover:opacity-90"
          >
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
        <div className="flex items-center gap-1 rounded-control border border-border bg-surface p-1">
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
                router.replace(item.id === "tunes" ? "/settings" : "/settings?tab=" + item.id, {
                  scroll: false,
                })
              }
              className={`cursor-pointer rounded-[3px] px-3 py-1.5 text-xs font-medium transition-colors ${
                tab === item.id ? "bg-elevated text-accent" : "text-text-muted hover:text-text"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <Link
          href={`/users/${encodeURIComponent(username || user.username)}`}
          className="rounded-control border border-border bg-surface px-3 py-1.5 font-mono text-xs text-text-muted transition-colors hover:border-accent/60 hover:text-text"
        >
          @{username || user.username} ↗
        </Link>
      </div>

      {tab === "tunes" && (
        <section className="space-y-4">
          {removalError && (
            <button
              type="button"
              onClick={() => setRemovalRevision((n) => n + 1)}
              className="text-xs text-danger"
            >
              {t(locale, "removalFailure")} {t(locale, "tryAgain")}
            </button>
          )}
          {pendingRemoval.length > 0 && (
            <div className="space-x-2 text-xs">
              <output>{t(locale, "removalPending")}</output>
              <button
                type="button"
                onClick={() => void handleDeleteTune(pendingRemoval[0], true)}
                className="text-danger"
              >
                {t(locale, "resumeRemoval")}
              </button>
            </div>
          )}
          {tuneFeedback && (
            <p className="rounded-control border border-border bg-surface px-3 py-2 text-xs text-accent">
              {tuneFeedback}
            </p>
          )}

          {editing && (
            <form
              onSubmit={(e) => void handleSaveTune(e)}
              className="space-y-3 rounded-panel border border-accent/60 bg-surface p-4 sm:p-5"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-text">{t(locale, "editTuneHeading")}</h2>
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  className="cursor-pointer text-xs text-text-muted hover:text-text"
                >
                  {t(locale, "cancel")}
                </button>
              </div>

              <div>
                <label htmlFor="edit-title" className="block text-xs font-medium text-text">
                  {t(locale, "fieldTitle")}
                </label>
                <input
                  id="edit-title"
                  type="text"
                  required
                  maxLength={MAX_TITLE_LENGTH}
                  value={editing.title}
                  onChange={(e) => setEditing({ ...editing, title: e.target.value })}
                  className="mt-1 w-full rounded-control border border-border bg-elevated px-3 py-2 text-sm text-text"
                />
              </div>

              <div>
                <label htmlFor="edit-desc" className="block text-xs font-medium text-text">
                  {t(locale, "fieldDescription")}
                </label>
                <textarea
                  id="edit-desc"
                  rows={3}
                  maxLength={MAX_DESCRIPTION_LENGTH}
                  value={editing.description}
                  onChange={(e) => setEditing({ ...editing, description: e.target.value })}
                  className="mt-1 w-full rounded-control border border-border bg-elevated px-3 py-2 text-sm text-text"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="edit-tags" className="block text-xs font-medium text-text">
                    {t(locale, "fieldTags")} ({splitTags(editing.tagsInput).length}/
                    {MAX_TAGS_PER_TUNE})
                  </label>
                  <input
                    id="edit-tags"
                    type="text"
                    value={editing.tagsInput}
                    onChange={(e) => setEditing({ ...editing, tagsInput: e.target.value })}
                    className="mt-1 w-full rounded-control border border-border bg-elevated px-3 py-2 text-sm text-text"
                  />
                </div>
                <div>
                  <label htmlFor="edit-status" className="block text-xs font-medium text-text">
                    {t(locale, "fieldVisibility")}
                  </label>
                  <select
                    id="edit-status"
                    value={editing.status}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        status: e.target.value === "draft" ? "draft" : "published",
                      })
                    }
                    className="mt-1 w-full rounded-control border border-border bg-elevated px-3 py-2 text-sm text-text"
                  >
                    <option value="published">{t(locale, "visibilityPublic")}</option>
                    <option value="draft">{t(locale, "visibilityDraftShort")}</option>
                  </select>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="submit"
                  disabled={tuneSaving}
                  className="cursor-pointer rounded-control bg-accent px-4 py-1.5 text-xs font-semibold text-accent-foreground disabled:opacity-40"
                >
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
              <Link
                href="/upload"
                className="mt-4 inline-flex rounded-control bg-accent px-4 py-2 text-xs font-semibold text-accent-foreground"
              >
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
                        className={`rounded-control border px-1.5 py-0.5 font-mono text-[10px] uppercase ${
                          tune.status === "published"
                            ? "border-track-5/50 bg-canvas text-track-5"
                            : "border-track-2/50 bg-canvas text-track-2"
                        }`}
                      >
                        {tune.status === "published"
                          ? t(locale, "visibilityPublic")
                          : t(locale, "visibilityDraftShort")}
                      </span>
                    </div>
                    <p className="font-mono text-[11px] text-text-muted">
                      {formatDurationMs(tune.durationMs)} · {tune.bpm} BPM · {tune.playCount}{" "}
                      {t(locale, "playsUnit")} · {tune.likeCount} {t(locale, "likesUnit")} ·{" "}
                      {formatRelativeDate(tune.createdAt)}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setEditing({
                          id: tune.id,
                          title: tune.title,
                          description: tune.description,
                          tagsInput: tune.tags.map((tag) => tag.name).join(", "),
                          status: tune.status,
                        })
                      }
                      className="cursor-pointer rounded-control border border-border bg-elevated px-3 py-1 text-xs font-medium text-text hover:border-accent/60"
                    >
                      {t(locale, "edit")}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteTune(tune.id)}
                      className="cursor-pointer rounded-control border border-danger/40 bg-elevated px-3 py-1 text-xs font-medium text-danger hover:bg-danger hover:text-danger-foreground"
                    >
                      {t(locale, "delete")}
                    </button>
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
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="mt-1.5 w-full rounded-control border border-border bg-elevated px-3 py-2 font-mono text-sm text-text"
              />
              <p className="mt-1 text-[11px] text-text-muted">{t(locale, "usernameHelp")}</p>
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
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="mt-1.5 w-full rounded-control border border-border bg-elevated px-3 py-2 text-sm text-text"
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
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                placeholder={t(locale, "bioPlaceholder")}
                className="mt-1.5 w-full rounded-control border border-border bg-elevated px-3 py-2 text-sm text-text placeholder:text-text-muted"
              />
            </div>

            {profileMessage && <p className="text-xs text-track-5">{profileMessage}</p>}
            {profileError && (
              <p role="alert" className="text-xs text-danger">
                {profileError}
              </p>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={profileSaving}
                className="cursor-pointer rounded-control bg-accent px-4 py-2 text-xs font-semibold text-accent-foreground disabled:opacity-40"
              >
                {profileSaving ? t(locale, "saving") : t(locale, "saveProfile")}
              </button>
            </div>
          </form>

          <section className="rounded-panel border border-danger/40 bg-surface p-5">
            <h2 className="text-sm font-semibold text-danger">{t(locale, "dangerZoneHeading")}</h2>
            <p className="mt-1 text-xs text-text-muted">{t(locale, "dangerZoneDesc")}</p>
            <button
              type="button"
              disabled={deletingAccount}
              onClick={() => void handleDeleteAccount()}
              className="mt-4 cursor-pointer rounded-control border border-danger bg-elevated px-4 py-2 text-xs font-semibold text-danger transition-colors hover:bg-danger hover:text-danger-foreground disabled:opacity-40"
            >
              {deletingAccount ? t(locale, "deletingAccount") : t(locale, "deleteAccount")}
            </button>
          </section>
        </div>
      )}
    </div>
  );
}
