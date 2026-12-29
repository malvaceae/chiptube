import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { users, type UserProfile } from "cdk-blocks";
import { useLocale } from "@/hooks/use-preferences";
import { useCurrentUser } from "@/hooks/use-current-user";
import { DeleteButton } from "@/components/ui/delete-button";
import { finishRemoval } from "@/lib/removal";
import { t, type MessageKey } from "@/lib/i18n";
import {
  MAX_BIO_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  MAX_USERNAME_LENGTH,
  type ProfileChanges,
} from "@/lib/validation/schemas";
export function Profile({ user }: { user: UserProfile }) {
  const locale = useLocale(),
    router = useRouter();
  const { profileSaved, signOut, refresh, recheckAccount } = useCurrentUser();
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
  const [deletingAccount, setDeletingAccount] = useState(false);
  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    if (profileSaving || deletingAccount) return;
    setProfileSaving(true);
    setProfileMessage(null);
    setProfileError(null);
    try {
      const updated = await users.updateProfile(user.id, changes);
      profileSaved(updated);
      setChanges({});
      setProfileMessage("profileSaved");
      router.refresh();
    } catch (error) {
      recheckAccount(error);
      setProfileError("updateFailed");
    } finally {
      setProfileSaving(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (profileSaving || deletingAccount) return;
    setDeletingAccount(true);
    setProfileError(null);
    try {
      if (!(await finishRemoval(() => users.deleteAccount(user.id)))) {
        setDeletingAccount(false);
        profileSaved({ ...user, deleting: true });
        return;
      }
      if (await signOut()) router.replace("/");
    } catch {
      setProfileError("deleteFailed");
      if (!user.deleting) refresh();
      setDeletingAccount(false);
    }
  };

  if (user.deleting)
    return (
      <div className="narrow stack">
        <p>{t(locale, "removalPending")}</p>
        {profileError && <p role="alert">{t(locale, profileError)}</p>}
        <button
          type="button"
          className="minor danger"
          disabled={deletingAccount}
          onClick={() => void handleDeleteAccount()}
        >
          {t(locale, deletingAccount ? "deletingAccount" : "resumeRemoval")}
        </button>
      </div>
    );
  return (
    <div className="narrow stack">
      <form className="stack" onSubmit={handleSaveProfile}>
        <label>
          {t(locale, "fieldUsername")}
          <input
            required
            maxLength={MAX_USERNAME_LENGTH}
            value={changes.username ?? user.username}
            onChange={(e) => editField("username", e.target.value)}
            disabled={profileSaving || deletingAccount}
            autoCapitalize="none"
            spellCheck={false}
          />
          <small>{t(locale, "usernameHelp")}</small>
        </label>
        <label>
          {t(locale, "fieldDisplayName")}
          <input
            required
            maxLength={MAX_DISPLAY_NAME_LENGTH}
            value={changes.displayName ?? user.displayName}
            onChange={(e) => editField("displayName", e.target.value)}
            disabled={profileSaving || deletingAccount}
          />
        </label>
        <label>
          {t(locale, "fieldBio")}
          <textarea
            rows={3}
            maxLength={MAX_BIO_LENGTH}
            value={changes.bio ?? user.bio}
            onChange={(e) => editField("bio", e.target.value)}
            disabled={profileSaving || deletingAccount}
          />
        </label>
        {profileMessage && <output>{t(locale, profileMessage)}</output>}
        <button
          className="primary"
          type="submit"
          disabled={profileSaving || deletingAccount || Object.keys(changes).length === 0}
        >
          {t(locale, profileSaving ? "saving" : "saveChanges")}
        </button>
      </form>
      {profileError && <p role="alert">{t(locale, profileError)}</p>}
      <Link className="minor" href={"/users/" + encodeURIComponent(user.username)}>
        @{user.username}
      </Link>
      <div className="info">
        <strong>{t(locale, "deleteAccount")}</strong>
        <p>{t(locale, "dangerZoneDesc")}</p>
      </div>
      <DeleteButton
        disabled={profileSaving || deletingAccount}
        locale={locale}
        label={t(locale, "deleteAccount")}
        subject={"@" + user.username}
        prompt={t(locale, "confirmDeleteAccount")}
        onDelete={handleDeleteAccount}
      />
    </div>
  );
}
