"use client";
import { lazy, Suspense, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Icon, type IconName } from "@/components/ui/icon";
import { Avatar } from "@/components/ui/avatar";
import { Popover } from "@/components/ui/popover";
import { useCurrentUser } from "@/hooks/use-current-user";
import { usePreferences } from "@/hooks/use-preferences";
import { useMidiImport } from "@/hooks/use-midi-import";
import { t } from "@/lib/i18n";
import { AccountProblem } from "./current-user";

const MidiPreview = lazy(() => import("@/components/playback/midi-preview"));
function MenuLink({ icon, label, href }: { icon: IconName; label: string; href: string }) {
  return (
    <Link
      className="row"
      href={href}
      onClick={(e) => e.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover()}
    >
      <Icon name={icon} />
      {label}
      <Icon name="next" size={15} />
    </Link>
  );
}
export function AccountMenu({
  beforeSignIn,
  onImport,
}: {
  beforeSignIn?: () => Promise<boolean>;
  onImport?: () => void;
}) {
  const { user, loading, signIn, signOut, problem } = useCurrentUser();
  const { locale, theme, color, setTheme, setLocale } = usePreferences();
  const [local, setLocal] = useState(false);
  const router = useRouter();
  const { setIncoming } = useMidiImport();
  const avatar = user ? <Avatar username={user.username} /> : <Icon name="person" size={20} />;
  return (
    <>
      <Popover className="user" id="accountPanel" label={t(locale, "accountMenu")} button={avatar}>
        <div className="who line">
          {user ? avatar : <Icon name="person" size={22} />}
          <div className="grow">
            <b>{loading ? t(locale, "loading") : (user?.displayName ?? t(locale, "guest"))}</b>
            <small>{t(locale, user ? "postingAs" : "guestStudio")}</small>
          </div>
          <button
            type="button"
            className="ib"
            aria-label={t(locale, "close")}
            popoverTarget="accountPanel"
            popoverTargetAction="hide"
          >
            <Icon name="close" />
          </button>
        </div>
        <div className="menu">
          {problem ? (
            <AccountProblem />
          ) : user ? (
            <>
              {!user.deleting && (
                <>
                  {user.username && (
                    <MenuLink
                      icon="person"
                      label={t(locale, "navMyChannel")}
                      href={"/users/" + encodeURIComponent(user.username)}
                    />
                  )}
                  <MenuLink
                    icon="folder"
                    label={t(locale, "tabMyTunes")}
                    href="/settings?tab=tunes"
                  />
                  <MenuLink icon="heart" label={t(locale, "tabLikes")} href="/settings?tab=likes" />
                </>
              )}
              <MenuLink
                icon="person"
                label={t(locale, user.deleting ? "resumeRemoval" : "editProfile")}
                href="/settings?tab=profile"
              />
            </>
          ) : (
            !loading && (
              <button
                type="button"
                className="row"
                popoverTarget="accountPanel"
                popoverTargetAction="hide"
                onClick={async () => {
                  if (!beforeSignIn || (await beforeSignIn())) signIn();
                }}
              >
                <Icon name="person" />
                {t(locale, "signIn")}
                <Icon name="next" size={15} />
              </button>
            )
          )}
          <div className="line">
            <button
              type="button"
              className="row grow"
              onClick={() => setTheme(color === "light" ? "dark" : "light")}
            >
              <Icon name={color === "light" ? "moon" : "sun"} />
              {t(locale, color === "light" ? "themeDark" : "themeLight")}
              <Icon name="next" size={15} />
            </button>
            <button
              type="button"
              className="chip"
              aria-label={t(locale, "followSystem")}
              title={t(locale, "followSystem")}
              aria-pressed={theme === "system"}
              onClick={() => setTheme(theme === "system" ? color : "system")}
            >
              {t(locale, "themeSystem")}
            </button>
          </div>
          <button
            type="button"
            className="row"
            onClick={() => setLocale(locale === "ja" ? "en" : "ja")}
          >
            <Icon name="globe" />
            {t(locale, "languageLabel")}
            <Icon name="next" size={15} />
          </button>
          <button
            type="button"
            className="row"
            popoverTarget="accountPanel"
            popoverTargetAction="hide"
            onClick={onImport ?? (() => setLocal(true))}
          >
            <Icon name="folder" />
            {t(locale, "previewLocal")}
            <Icon name="next" size={15} />
          </button>
          {user && (
            <button
              type="button"
              className="row"
              popoverTarget="accountPanel"
              popoverTargetAction="hide"
              onClick={() => void signOut()}
            >
              <Icon name="person" />
              {t(locale, "signOut")}
              <Icon name="next" size={15} />
            </button>
          )}
        </div>
      </Popover>
      {local && (
        <Suspense fallback={<output>{t(locale, "loading")}</output>}>
          <MidiPreview
            onDismiss={() => setLocal(false)}
            onEdit={(input) => {
              setLocal(false);
              setIncoming(input);
              router.push("/studio");
            }}
          />
        </Suspense>
      )}
    </>
  );
}
