"use client";

import Link from "next/link";
import { users, type TuneListItem, type Page, type UserProfile } from "cdk-blocks";
import { PageControls } from "@/components/catalog/page-controls";
import { TuneCard } from "@/components/catalog/tune-card";
import { Avatar } from "@/components/ui/avatar";
import { useCurrentUser } from "@/hooks/use-current-user";
import { usePages } from "@/hooks/use-pages";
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
  const { user } = useCurrentUser();
  const { items, controls } = usePages(tunes, async (cursor) => {
    const page = await users.getByUsername(profile.username, { cursor });
    if (page?.profile.id !== profile.id) throw new Error("Profile changed");
    return page.tunes;
  });
  const owner = user?.id === profile.id && !user.deleting;
  return (
    <>
      <div className="byline line">
        <Avatar username={profile.username} image={profile.avatar} />
        <div className="profileHeading line grow">
          <h1>{profile.displayName}</h1>
          {owner && (
            <Link className="minor" href="/settings?tab=profile">
              {t(locale, "profileEditLink")}
            </Link>
          )}
        </div>
      </div>
      {profile.bio && <p className="profileBio">{profile.bio}</p>}
      <div className="profileHeading line">
        <h2>{t(locale, "publishedTunesHeading")}</h2>
        {owner && (
          <Link className="minor" href="/settings?tab=tunes">
            {t(locale, "tabMyTunes")}
          </Link>
        )}
      </div>
      <div className="cards">
        {items.map((tune) => (
          <TuneCard key={tune.id} tune={tune} />
        ))}
      </div>
      {!items.length && <p>{t(locale, "emptyProfile")}</p>}
      <PageControls {...controls} />
    </>
  );
}
