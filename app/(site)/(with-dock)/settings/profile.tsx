import { useRouter } from "next/navigation";
import { useContext, useState, type FormEvent } from "react";
import { users, type UserProfile } from "cdk-blocks";
import { DeleteButton } from "@/components/ui/delete-button";
import { Notify } from "@/components/ui/notifications";
import { useCurrentUser } from "@/hooks/use-current-user";
import { useLocale } from "@/hooks/use-preferences";
import { t, type MessageKey } from "@/lib/i18n";
import { finishRemoval } from "@/lib/removal";
import {
  MAX_BIO_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  MAX_USERNAME_LENGTH,
  profileChangesSchema,
  type ProfileChanges,
} from "@/lib/validation/schemas";

export function Profile({ user }: { user: UserProfile }) {
  const { profileSaved, signOut, refresh, recheckAccount, isCurrentAccount } = useCurrentUser();
  const router = useRouter();
  const locale = useLocale();
  const notify = useContext(Notify);
  const [changes, setChanges] = useState<ProfileChanges>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  function change(name: keyof ProfileChanges, value: string) {
    setError(null);
    setChanges((previous) => {
      const next = { ...previous, [name]: value };
      if (user[name] === value) delete next[name];
      return next;
    });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await users.updateProfile(user.id, profileChangesSchema.parse(changes));
      if (!isCurrentAccount()) return;
      profileSaved(next);
      setChanges({});
      notify("profileSaved");
      router.refresh();
    } catch (failure) {
      recheckAccount(failure);
      setError("updateFailed");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const complete = await finishRemoval(() => users.deleteAccount(user.id));
      if (!isCurrentAccount()) return;
      if (!complete) profileSaved({ ...user, deleting: true });
      else if (await signOut()) router.replace("/");
    } catch (failure) {
      recheckAccount(failure);
      setError("deleteFailed");
      if (isCurrentAccount() && !user.deleting) refresh();
    } finally {
      setBusy(false);
    }
  }

  if (user.deleting)
    return (
      <div className="narrow stack">
        <p>{t(locale, "removalPending")}</p>
        {error && <p role="alert">{t(locale, error)}</p>}
        <button type="button" className="minor danger" disabled={busy} onClick={remove}>
          {t(locale, busy ? "deletingAccount" : "resumeRemoval")}
        </button>
      </div>
    );

  return (
    <form className="narrow stack" onSubmit={save}>
      <label>
        {t(locale, "fieldDisplayName")}
        <span className="fieldFrame">
          <input
            id="displayName"
            required
            maxLength={MAX_DISPLAY_NAME_LENGTH}
            disabled={busy}
            value={changes.displayName ?? user.displayName}
            onChange={(event) => change("displayName", event.target.value)}
          />
        </span>
      </label>
      <label>
        {t(locale, "fieldBio")}
        <textarea
          id="bio"
          rows={3}
          maxLength={MAX_BIO_LENGTH}
          disabled={busy}
          value={changes.bio ?? user.bio}
          onChange={(event) => change("bio", event.target.value)}
        />
      </label>
      <label>
        {t(locale, "fieldUsername")}
        <span className="fieldFrame">
          <input
            required
            autoCapitalize="none"
            spellCheck={false}
            disabled={busy}
            maxLength={MAX_USERNAME_LENGTH}
            value={changes.username ?? user.username}
            onChange={(event) => change("username", event.target.value)}
          />
        </span>
        <small>{t(locale, "usernameHelp")}</small>
      </label>
      <button type="submit" className="primary" disabled={busy || !Object.keys(changes).length}>
        {t(locale, busy ? "saving" : "saveChanges")}
      </button>
      {error && <p role="alert">{t(locale, error)}</p>}
      <details>
        <summary>{t(locale, "deleteAccount")}</summary>
        <div className="stack">
          <div className="info">
            <strong>@{user.username}</strong>
            <p>{t(locale, "dangerZoneDesc")}</p>
          </div>
          <DeleteButton
            locale={locale}
            label={t(locale, "deleteAccount")}
            disabled={busy}
            subject={"@" + user.username}
            prompt={t(locale, "confirmDeleteAccount")}
            onDelete={remove}
          />
        </div>
      </details>
    </form>
  );
}
