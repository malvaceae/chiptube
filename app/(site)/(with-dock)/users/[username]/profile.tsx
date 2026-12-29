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
  const byline = (
    <div className="byline line">
      <Avatar username={profile.username} />
      <h1>{profile.displayName}</h1>
    </div>
  );
  const heading = <h2>{t(locale, "publishedTunesHeading")}</h2>;
  const empty = !items.length && <p>{t(locale, "emptyProfile")}</p>;

  if (user?.id === profile.id && !user.deleting) {
    return (
      <div className="narrow stack">
        {byline}
        {profile.bio && <p>{profile.bio}</p>}
        <div className="line">
          <Link className="minor" href="/settings?tab=profile">
            {t(locale, "profileEditLink")}
          </Link>
          <Link className="minor" href="/settings?tab=tunes">
            {t(locale, "tabMyTunes")}
          </Link>
        </div>
        {heading}
        {items.map((tune) => (
          <div className="info" key={tune.id}>
            <strong>
              <Link href={"/tunes/" + tune.id}>{tune.title}</Link>
            </strong>
            <p>{t(locale, "uploadedPublic")}</p>
          </div>
        ))}
        {empty}
        <PageControls {...controls} />
      </div>
    );
  }

  return (
    <>
      {byline}
      {heading}
      <div className="cards">
        {items.map((tune) => (
          <TuneCard key={tune.id} tune={tune} />
        ))}
      </div>
      {empty}
      <PageControls {...controls} />
    </>
  );
}
