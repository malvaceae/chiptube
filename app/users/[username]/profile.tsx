"use client";

import Link from "next/link";
import { usePages } from "@/components/tunes/use-pages";
import { users, type Page, type TuneListItem, type UserProfile } from "cdk-blocks";
import { TuneCard } from "@/components/tunes/tune-card";
import { useLocale } from "@/components/shell/preferences";
import { formatCount, formatDate } from "@/lib/format";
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

  return (
    <div className="space-y-6">
      <section className="border-b border-border pb-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="inline-flex size-10 items-center justify-center rounded-panel border border-border bg-surface font-mono text-base font-semibold text-accent">
                {profile.displayName.trim().charAt(0).toUpperCase() || "C"}
              </span>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-xl font-semibold tracking-tight text-text">
                    {profile.displayName}
                  </h1>
                  <span className="rounded-control border border-border bg-surface px-2 py-0.5 font-mono text-xs text-text-muted">
                    @{profile.username}
                  </span>
                </div>
                <p className="mt-0.5 font-mono text-xs text-text-muted">
                  {t(locale, "joinedLabel")} {formatDate(profile.createdAt, locale)}
                  {total != null && ` · ${formatCount(total, locale, "tune")}`}
                </p>
              </div>
            </div>
            {profile.bio && (
              <p className="max-w-2xl pt-2 text-sm leading-relaxed whitespace-pre-wrap text-text-muted">
                {profile.bio}
              </p>
            )}
          </div>
        </div>
      </section>

      <section aria-labelledby="user-tunes-heading" className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 id="user-tunes-heading" className="text-sm font-semibold text-text">
            {t(locale, "publishedTunesHeading")}
          </h2>
          <span className="font-mono text-xs text-text-muted">{total}</span>
        </div>

        {items.length === 0 ? (
          <div className="rounded-panel border border-border bg-surface px-6 py-10 text-center text-sm text-text-muted">
            {t(locale, "noTunesFound")}{" "}
            <Link href="/" className="text-accent hover:underline">
              {t(locale, "exploreChipTube")}
            </Link>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {items.map((tune) => (
              <TuneCard key={tune.id} tune={tune} />
            ))}
          </div>
        )}
        {controls}
      </section>
    </div>
  );
}
