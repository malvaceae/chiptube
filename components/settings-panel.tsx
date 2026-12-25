"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { tunes, users, type TuneListItem } from "cdk-blocks";
import { TuneCard } from "@/components/tune-card";
import { useCurrentUser } from "@/components/use-auth";
import { formatDurationMs, formatRelativeDate } from "@/lib/format";
import {
  MAX_BIO_LENGTH,
  MAX_DESCRIPTION_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  MAX_TAGS_PER_TUNE,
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
  const router = useRouter();
  const { authState, user, loading, signIn, signOut } = useCurrentUser();

  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [myTunes, setMyTunes] = useState<TuneListItem[]>([]);
  const [myLikes, setMyLikes] = useState<TuneListItem[]>([]);
  const [loadedForUserId, setLoadedForUserId] = useState<string | null>(null);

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
  const [deletingAccount, setDeletingAccount] = useState(false);

  if (user && profileInitializedFor !== user.id) {
    setProfileInitializedFor(user.id);
    setUsername(user.username);
    setDisplayName(user.displayName);
    setBio(user.bio);
  }

  const dataLoading = Boolean(user && loadedForUserId !== user.id);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    Promise.all([users.listMyTunes(), users.listMyLikes()]).then(([owned, liked]) => {
      if (!cancelled) {
        setMyTunes(owned);
        setMyLikes(liked);
        setLoadedForUserId(user.id);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [user]);

  const handleSaveTune = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;

    setTuneSaving(true);
    setTuneFeedback(null);
    try {
      const tags = editing.tagsInput
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, MAX_TAGS_PER_TUNE);

      await tunes.update({
        id: editing.id,
        title: editing.title.trim(),
        description: editing.description.trim(),
        tags,
        status: editing.status,
      });

      const refreshed = await users.listMyTunes();
      setMyTunes(refreshed);
      setEditing(null);
      setTuneFeedback("Tune updated.");
    } catch (err: unknown) {
      setTuneFeedback(err instanceof Error ? err.message : "Failed to update tune.");
    } finally {
      setTuneSaving(false);
    }
  };

  const handleDeleteTune = async (tuneId: string) => {
    if (!window.confirm("Delete this tune and its MIDI file permanently?")) return;
    setTuneFeedback(null);
    try {
      await tunes.remove(tuneId);
      setMyTunes((prev) => prev.filter((t) => t.id !== tuneId));
      if (editing?.id === tuneId) setEditing(null);
    } catch (err: unknown) {
      setTuneFeedback(err instanceof Error ? err.message : "Failed to delete tune.");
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
      setProfileMessage("Profile saved.");
      router.refresh();
    } catch (err: unknown) {
      setProfileError(err instanceof Error ? err.message : "Failed to save profile.");
    } finally {
      setProfileSaving(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (
      !window.confirm(
        "Delete your account, all published/draft tunes, MIDI files, likes, and comments permanently?",
      )
    ) {
      return;
    }
    setDeletingAccount(true);
    try {
      await users.deleteAccount();
      await signOut();
      router.push("/");
    } catch (err: unknown) {
      setProfileError(err instanceof Error ? err.message : "Failed to delete account.");
      setDeletingAccount(false);
    }
  };

  if (loading) {
    return (
      <div className="rounded-panel border border-border bg-surface p-6 text-sm text-text-muted">
        Loading account...
      </div>
    );
  }

  if (authState?.state !== "signedIn" || !user) {
    return (
      <div className="rounded-panel border border-border bg-surface p-8 text-center">
        <p className="font-accent text-xs tracking-wider text-accent">SIGN IN REQUIRED</p>
        <p className="mt-2 text-sm text-text">
          Sign in to manage your profile, tunes, and liked tracks.
        </p>
        <button
          type="button"
          onClick={signIn}
          className="mt-5 cursor-pointer rounded-control bg-accent px-4 py-2 text-xs font-semibold text-accent-foreground transition-opacity hover:opacity-90"
        >
          Sign in
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 rounded-control border border-border bg-surface p-1">
          {(
            [
              { id: "tunes", label: `My Tunes (${myTunes.length})` },
              { id: "likes", label: `Likes (${myLikes.length})` },
              { id: "profile", label: "Profile & Account" },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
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
                <h2 className="text-sm font-semibold text-text">Edit Tune</h2>
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  className="cursor-pointer text-xs text-text-muted hover:text-text"
                >
                  Cancel
                </button>
              </div>

              <div>
                <label htmlFor="edit-title" className="block text-xs font-medium text-text">
                  Title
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
                  Description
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
                    Tags (comma separated)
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
                    Visibility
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
                    <option value="published">Public</option>
                    <option value="draft">Draft</option>
                  </select>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="submit"
                  disabled={tuneSaving}
                  className="cursor-pointer rounded-control bg-accent px-4 py-1.5 text-xs font-semibold text-accent-foreground disabled:opacity-40"
                >
                  {tuneSaving ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </form>
          )}

          {dataLoading ? (
            <div className="rounded-panel border border-border bg-surface p-6 text-xs text-text-muted">
              Loading tunes...
            </div>
          ) : myTunes.length === 0 ? (
            <div className="rounded-panel border border-border bg-surface p-8 text-center">
              <p className="text-sm text-text">You haven&apos;t uploaded any tunes yet.</p>
              <Link
                href="/upload"
                className="mt-4 inline-flex rounded-control bg-accent px-4 py-2 text-xs font-semibold text-accent-foreground"
              >
                Upload a MIDI file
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
                        {tune.status}
                      </span>
                    </div>
                    <p className="font-mono text-[11px] text-text-muted">
                      {formatDurationMs(tune.durationMs)} · {tune.bpm} BPM · {tune.playCount} PLAY ·{" "}
                      {tune.likeCount} LIKE · {formatRelativeDate(tune.createdAt)}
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
                          tagsInput: tune.tags.map((t) => t.name).join(", "),
                          status: tune.status,
                        })
                      }
                      className="cursor-pointer rounded-control border border-border bg-elevated px-3 py-1 text-xs font-medium text-text hover:border-accent/60"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteTune(tune.id)}
                      className="cursor-pointer rounded-control border border-danger/40 bg-elevated px-3 py-1 text-xs font-medium text-danger hover:bg-danger hover:text-danger-foreground"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {tab === "likes" && (
        <section>
          {myLikes.length === 0 ? (
            <div className="rounded-panel border border-border bg-surface p-8 text-center text-sm text-text-muted">
              No liked tunes yet.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {myLikes.map((tune) => (
                <TuneCard key={tune.id} tune={tune} />
              ))}
            </div>
          )}
        </section>
      )}

      {tab === "profile" && (
        <div className="space-y-6">
          <form
            onSubmit={(e) => void handleSaveProfile(e)}
            className="space-y-4 rounded-panel border border-border bg-surface p-5"
          >
            <h2 className="text-sm font-semibold text-text">Public Profile</h2>

            <div>
              <label htmlFor="profile-username" className="block text-xs font-semibold text-text">
                Username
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
              <p className="mt-1 text-[11px] text-text-muted">
                Lowercase letters, numbers, underscores, and hyphens (3 ~ 30 characters).
              </p>
            </div>

            <div>
              <label
                htmlFor="profile-display-name"
                className="block text-xs font-semibold text-text"
              >
                Display Name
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
                Bio
              </label>
              <textarea
                id="profile-bio"
                rows={3}
                maxLength={MAX_BIO_LENGTH}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                placeholder="Tell listeners about your music and synth setup..."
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
                {profileSaving ? "Saving..." : "Save Profile"}
              </button>
            </div>
          </form>

          <section className="rounded-panel border border-danger/40 bg-surface p-5">
            <h2 className="text-sm font-semibold text-danger">Danger Zone</h2>
            <p className="mt-1 text-xs text-text-muted">
              Deleting your account permanently removes your profile, all uploaded tunes, MIDI files
              in storage, likes, and comments.
            </p>
            <button
              type="button"
              disabled={deletingAccount}
              onClick={() => void handleDeleteAccount()}
              className="mt-4 cursor-pointer rounded-control border border-danger bg-elevated px-4 py-2 text-xs font-semibold text-danger transition-colors hover:bg-danger hover:text-danger-foreground disabled:opacity-40"
            >
              {deletingAccount ? "Deleting Account..." : "Delete Account"}
            </button>
          </section>
        </div>
      )}
    </div>
  );
}
