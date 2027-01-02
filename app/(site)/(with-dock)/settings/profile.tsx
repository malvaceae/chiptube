import { useRouter } from "next/navigation";
import { useContext, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { users, type UserProfile } from "cdk-blocks";
import { Avatar } from "@/components/ui/avatar";
import { DeleteButton } from "@/components/ui/delete-button";
import { Notify } from "@/components/ui/notifications";
import { preventRepeatEnter } from "@/components/ui/panel-activation";
import { useCurrentUser } from "@/hooks/use-current-user";
import { useLocale } from "@/hooks/use-preferences";
import { t, type MessageKey } from "@/lib/i18n";
import { finishRemoval } from "@/lib/removal";
import {
  AVATAR_SIZE,
  MAX_BIO_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  MAX_USERNAME_LENGTH,
  profileChangesSchema,
  type ProfileChanges,
} from "@/lib/validation/schemas";

type ProfileField = "displayName" | "bio" | "username";

const imageTypes = ["image/jpeg", "image/png", "image/webp"];

async function readImage(file: File) {
  if (!imageTypes.includes(file.type) || file.size > 5 * 1024 ** 2)
    throw new Error("Invalid image");
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = AVATAR_SIZE;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas unavailable");
    const side = Math.min(bitmap.width, bitmap.height);
    context.drawImage(
      bitmap,
      (bitmap.width - side) / 2,
      (bitmap.height - side) / 2,
      side,
      side,
      0,
      0,
      AVATAR_SIZE,
      AVATAR_SIZE,
    );
    const { data } = context.getImageData(0, 0, AVATAR_SIZE, AVATAR_SIZE);
    return { preview: canvas.toDataURL(), pixels: btoa(String.fromCharCode(...data)) };
  } finally {
    bitmap.close();
  }
}

export function Profile({ user }: { user: UserProfile }) {
  const { profileSaved, signOut, refresh, recheckAccount, isCurrentAccount } = useCurrentUser();
  const router = useRouter();
  const locale = useLocale();
  const notify = useContext(Notify);
  const picker = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const displayNameField = useRef<HTMLInputElement>(null);
  const bioField = useRef<HTMLTextAreaElement>(null);
  const usernameField = useRef<HTMLInputElement>(null);
  const resume = useRef<HTMLButtonElement>(null);
  const busyRef = useRef(false);
  const [changes, setChanges] = useState<ProfileChanges>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const [removalFailed, setRemovalFailed] = useState(false);
  const [fieldError, setFieldError] = useState<{ field: ProfileField; message: MessageKey } | null>(
    null,
  );
  const hasChanges = Object.keys(changes).length > 0;
  const usernameChanged = changes.username !== undefined && changes.username !== user.username;
  const displayNameError = fieldError?.field === "displayName" ? fieldError.message : null;
  const bioError = fieldError?.field === "bio" ? fieldError.message : null;
  const usernameError = fieldError?.field === "username" ? fieldError.message : null;

  useLayoutEffect(() => {
    if (user.deleting && document.activeElement === document.body) resume.current?.focus();
  }, [user.deleting]);

  function focusField(field: ProfileField) {
    const input =
      field === "displayName"
        ? displayNameField.current
        : field === "bio"
          ? bioField.current
          : usernameField.current;
    input?.focus({ preventScroll: true });
    input?.scrollIntoView({ block: "center" });
  }

  async function selectImage(file: File) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const image = await readImage(file);
      if (!isCurrentAccount()) return;
      setPreview(image.preview);
      setChanges((previous) => ({
        ...previous,
        avatar: { format: "rgba8", pixels: image.pixels },
      }));
    } catch {
      setError("invalidImage");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function change(name: ProfileField, value: string) {
    if (busyRef.current) return;
    setError(null);
    if (fieldError?.field === name) setFieldError(null);
    setChanges((previous) => {
      const next = { ...previous, [name]: value };
      if (user[name] === value) delete next[name];
      return next;
    });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busyRef.current || !hasChanges) return;
    const checked = profileChangesSchema.safeParse(changes);
    if (!checked.success) {
      setError(null);
      const field = checked.error.issues[0]?.path[0];
      if (field === "username") {
        setFieldError({ field: "username", message: "usernameInvalid" });
        focusField("username");
      } else if (field === "displayName") {
        const value = changes.displayName ?? user.displayName;
        setFieldError({
          field: "displayName",
          message: value.trim() ? "checkDisplayName" : "displayNameRequired",
        });
        focusField("displayName");
      } else if (field === "bio") {
        setFieldError({ field: "bio", message: "checkBio" });
        focusField("bio");
      } else {
        setError("updateFailed");
      }
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setFieldError(null);
    try {
      const next = await users.updateProfile(user.id, checked.data);
      if (!isCurrentAccount()) return;
      profileSaved(next);
      setChanges({});
      setPreview(null);
      notify("profileSaved");
      router.refresh();
    } catch (failure) {
      recheckAccount(failure);
      if (
        checked.data.username !== undefined &&
        failure &&
        typeof failure === "object" &&
        "status" in failure &&
        failure.status === 409
      ) {
        setFieldError({ field: "username", message: "usernameTaken" });
        focusField("username");
      } else {
        setError("updateFailed");
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function remove() {
    if (busyRef.current || !isCurrentAccount()) return t(locale, "deleteFailed");
    busyRef.current = true;
    setBusy(true);
    setRemovalFailed(false);
    try {
      const complete = await finishRemoval(() => users.deleteAccount(user.id));
      if (!isCurrentAccount()) return;
      if (!complete) profileSaved({ ...user, deleting: true });
      else if (await signOut()) router.replace("/");
    } catch (failure) {
      const expired = recheckAccount(failure, "deleteAccount");
      setRemovalFailed(true);
      if (!expired && isCurrentAccount() && !user.deleting) refresh();
      return t(locale, "deleteFailed");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  if (user.deleting)
    return (
      <div className="narrow stack">
        <p>{t(locale, "removalPending")}</p>
        {removalFailed && (
          <p id="removalFailed" role="alert">
            {t(locale, "deleteFailed")}
          </p>
        )}
        <button
          ref={resume}
          type="button"
          className="minor danger"
          aria-disabled={busy || undefined}
          aria-busy={busy || undefined}
          aria-describedby={removalFailed ? "removalFailed" : undefined}
          onKeyDown={preventRepeatEnter}
          onClick={remove}
        >
          {t(locale, busy ? "deletingAccount" : "resumeRemoval")}
        </button>
      </div>
    );

  return (
    <div className="narrow profileSettings">
      <form className="stack" noValidate onSubmit={save}>
        <fieldset>
          <legend>{t(locale, "profileImage")}</legend>
          <div className="line profileImage">
            <Avatar
              user={user}
              username={changes.username}
              preview={changes.avatar === undefined ? undefined : preview}
            />
            <input
              type="file"
              hidden
              ref={picker}
              accept={imageTypes.join(",")}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void selectImage(file);
              }}
            />
            <button
              className="minor"
              type="button"
              disabled={busy}
              onClick={() => picker.current?.click()}
            >
              {t(locale, "changeImage")}
            </button>
            {(changes.avatar === undefined ? user.avatar : preview) && (
              <button
                type="button"
                className="minor danger"
                disabled={busy}
                onClick={() => {
                  setPreview(null);
                  setError(null);
                  setChanges((previous) => {
                    const next = { ...previous };
                    if (user.avatar) next.avatar = null;
                    else delete next.avatar;
                    return next;
                  });
                }}
              >
                {t(locale, "delete")}
              </button>
            )}
          </div>
        </fieldset>
        <label>
          {t(locale, "fieldDisplayName")}
          <span className="fieldFrame">
            <input
              id="displayName"
              ref={displayNameField}
              required
              maxLength={MAX_DISPLAY_NAME_LENGTH}
              readOnly={busy}
              aria-disabled={busy || undefined}
              aria-invalid={displayNameError ? true : undefined}
              aria-describedby={displayNameError ? "displayNameError" : undefined}
              value={changes.displayName ?? user.displayName}
              onKeyDown={preventRepeatEnter}
              onChange={(event) => change("displayName", event.target.value)}
            />
          </span>
          {displayNameError && (
            <span id="displayNameError" role="alert">
              {t(locale, displayNameError)}
            </span>
          )}
        </label>
        <label>
          {t(locale, "fieldBio")}
          <textarea
            id="bio"
            ref={bioField}
            rows={3}
            maxLength={MAX_BIO_LENGTH}
            readOnly={busy}
            aria-disabled={busy || undefined}
            aria-invalid={bioError ? true : undefined}
            aria-describedby={bioError ? "bioError" : undefined}
            value={changes.bio ?? user.bio}
            onChange={(event) => change("bio", event.target.value)}
          />
          {bioError && (
            <span id="bioError" role="alert">
              {t(locale, bioError)}
            </span>
          )}
        </label>
        <label>
          {t(locale, "fieldUsername")}
          <span className="fieldFrame">
            <input
              id="username"
              ref={usernameField}
              required
              autoCapitalize="none"
              spellCheck={false}
              readOnly={busy}
              aria-disabled={busy || undefined}
              aria-invalid={usernameError ? true : undefined}
              aria-describedby={
                (usernameError ? "usernameError " : "") +
                "usernameHelp" +
                (usernameChanged ? " usernameRenameNotice" : "")
              }
              maxLength={MAX_USERNAME_LENGTH}
              value={changes.username ?? user.username}
              onKeyDown={preventRepeatEnter}
              onChange={(event) => change("username", event.target.value)}
            />
          </span>
          {usernameError && (
            <span id="usernameError" role="alert">
              {t(locale, usernameError)}
            </span>
          )}
          <span>
            <small id="usernameHelp">{t(locale, "usernameHelp")}</small>
            <span id="usernameRenameNotice" aria-live="polite">
              <small>{usernameChanged ? t(locale, "usernameRenameNotice") : null}</small>
            </span>
          </span>
        </label>
        <button
          type="submit"
          className="primary"
          aria-disabled={busy || !hasChanges || undefined}
          aria-busy={busy || undefined}
          onKeyDown={preventRepeatEnter}
        >
          {t(locale, busy ? "saving" : "saveChanges")}
        </button>
        {error && <p role="alert">{t(locale, error)}</p>}
      </form>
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
    </div>
  );
}
