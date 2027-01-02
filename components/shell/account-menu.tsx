"use client";

import { lazy, Suspense, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Icon, type IconName } from "@/components/ui/icon";
import { Avatar } from "@/components/ui/avatar";
import { panelActivation } from "@/components/ui/panel-activation";
import { Popover } from "@/components/ui/popover";
import { usePreferences } from "@/hooks/use-preferences";
import { useCurrentUser } from "@/hooks/use-current-user";
import { useMidiImport } from "@/hooks/use-midi-import";
import { t } from "@/lib/i18n";
import { profileHref } from "@/lib/profile-path";
import { AccountProblem } from "./current-user";

const MidiPreview = lazy(() => import("@/components/playback/midi-preview"));

export function openAccount() {
  const panel = document.getElementById("accountPanel");
  if (panel && !panel.matches(":popover-open")) panel.showPopover();
}

function Row({
  icon,
  label,
  href,
  opensPanel,
  deferEnter,
  onClick,
}: {
  icon: IconName;
  label: string;
  href?: string;
  opensPanel?: boolean;
  deferEnter?: boolean;
  onClick?: () => void;
}) {
  const content = (
    <>
      <Icon name={icon} />
      {label}
      {(href || opensPanel) && <Icon name="next" size={15} />}
    </>
  );
  if (href)
    return (
      <Link
        href={href}
        className="row"
        onClick={(event) => event.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover()}
      >
        {content}
      </Link>
    );
  return (
    <button
      type="button"
      className="row"
      {...((deferEnter ?? opensPanel) && panelActivation)}
      onClick={onClick}
    >
      {content}
    </button>
  );
}

export function AccountMenu({
  beforeSignIn,
  onImport,
}: {
  beforeSignIn?: () => Promise<boolean>;
  onImport?: () => void;
}) {
  const { locale, color, theme, setTheme, setLocale } = usePreferences();
  const { user, loading, problem, signIn, signOut } = useCurrentUser();
  const closeButton = useRef<HTMLButtonElement>(null);
  const [preview, setPreview] = useState(false);
  const { setIncoming } = useMidiImport();
  const router = useRouter();
  const portrait = user && <Avatar username={user.username} image={user.avatar} />;
  const fallbackName =
    problem === "sessionFailed" || problem === "signOutFailed" ? "signInStatusUnknown" : "guest";
  const light = color === "light";
  const close = () => document.getElementById("accountPanel")?.hidePopover();
  return (
    <>
      <Popover
        id="accountPanel"
        className="user"
        label={t(locale, user ? "accountMenu" : "guestMenu")}
        button={portrait ?? <Icon name="person" size={20} />}
      >
        <div className="who line">
          {portrait ?? <Icon name="person" size={22} />}
          <div className="grow">
            <b>{loading ? t(locale, "loading") : (user?.displayName ?? t(locale, fallbackName))}</b>
            <small>{t(locale, user ? "postingAs" : "guestStudio")}</small>
          </div>
          <button
            type="button"
            className="ib"
            aria-label={t(locale, "close")}
            title={t(locale, "close")}
            ref={closeButton}
            popoverTarget="accountPanel"
            popoverTargetAction="hide"
          >
            <Icon name="close" />
          </button>
        </div>
        <div className="menu">
          {problem ? (
            <AccountProblem retryTarget={closeButton} />
          ) : user ? (
            <>
              {!user.deleting && (
                <>
                  {user.username && (
                    <Row
                      icon="person"
                      label={t(locale, "navMyChannel")}
                      href={profileHref(user.username)}
                    />
                  )}
                  <Row icon="folder" label={t(locale, "tabMyTunes")} href="/settings?tab=tunes" />
                  <Row icon="heart" label={t(locale, "tabLikes")} href="/settings?tab=likes" />
                </>
              )}
              <Row
                icon="person"
                label={t(locale, user.deleting ? "resumeRemoval" : "editProfile")}
                href="/settings?tab=profile"
              />
            </>
          ) : (
            !loading && (
              <Row
                icon="person"
                label={t(locale, "signIn")}
                opensPanel
                onClick={async () => {
                  close();
                  if (!beforeSignIn || (await beforeSignIn())) signIn();
                }}
              />
            )
          )}
          <Row
            icon={light ? "moon" : "sun"}
            label={t(locale, light ? "themeDark" : "themeLight")}
            onClick={() => {
              close();
              setTheme(light ? "dark" : "light");
            }}
          />
          <Row
            icon="globe"
            label={t(locale, "languageLabel")}
            onClick={() => setLocale(locale === "ja" ? "en" : "ja")}
          />
          <Row
            icon="folder"
            label={t(locale, "previewLocal")}
            opensPanel
            onClick={() => {
              close();
              if (onImport) onImport();
              else setPreview(true);
            }}
          />
          {user && (
            <Row
              icon="person"
              label={t(locale, "signOut")}
              onClick={async () => {
                close();
                if ((await signOut()) && window.location.pathname !== "/") router.replace("/");
              }}
            />
          )}
        </div>
        <button
          type="button"
          className="systemTheme"
          aria-pressed={theme === "system"}
          onClick={() => {
            close();
            setTheme(theme === "system" ? color : "system");
          }}
        >
          <Icon name={theme === "system" ? "check" : "gear"} size={15} />
          {t(locale, "followSystem")}
        </button>
      </Popover>
      {preview && (
        <Suspense fallback={<output>{t(locale, "loading")}</output>}>
          <MidiPreview
            onDismiss={() => setPreview(false)}
            onEdit={(input) => {
              setPreview(false);
              setIncoming(input);
              router.push("/studio");
            }}
          />
        </Suspense>
      )}
    </>
  );
}
