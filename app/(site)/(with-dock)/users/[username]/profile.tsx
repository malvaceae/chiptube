"use client";
import { Avatar } from "@/components/ui/avatar";
import { PageControls } from "@/components/catalog/page-controls";
import { useCurrentUser } from "@/hooks/use-current-user";
import Link from "next/link";
import { usePages } from "@/hooks/use-pages";
import { users, type Page, type TuneListItem, type UserProfile } from "cdk-blocks";
import { TuneCard } from "@/components/catalog/tune-card";
import { useLocale } from "@/hooks/use-preferences";

import { t } from "@/lib/i18n";

export function UserProfileView({
  profile,
  tunes,
}: {
  profile: UserProfile;
  tunes: Page<TuneListItem>;
}) {
  const locale = useLocale();
  const { items, total, controls } = usePages(tunes, async (cursor) => {
    const data = await users.getByUsername(profile.username, { cursor });
    if (data?.profile.id !== profile.id) throw new Error("Profile changed");
    return data.tunes;
  });

  const { user } = useCurrentUser();
  return (
    <>
      <div className="byline line">
        <Avatar username={profile.username} />
        <h1>{profile.displayName}</h1>
      </div>
      {profile.bio && <p className="bio">{profile.bio}</p>}
      {user?.id === profile.id && (
        <div className="line wrap">
          <Link href="/settings?tab=profile" className="minor">
            {t(locale, "tabProfile")}
          </Link>
          <Link href="/settings?tab=tunes" className="minor">
            {t(locale, "tabMyTunes")}
          </Link>
        </div>
      )}
      <h2>
        {t(locale, "publishedTunesHeading")} <span className="mono dim">{total}</span>
      </h2>
      {items.length ? (
        <div className="cards">
          {items.map((tune) => (
            <TuneCard key={tune.id} tune={tune} />
          ))}
        </div>
      ) : (
        <p>{t(locale, "emptyProfile")}</p>
      )}
      <PageControls {...controls} />
    </>
  );
}
