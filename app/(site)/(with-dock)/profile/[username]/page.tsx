import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { users } from "cdk-blocks";
import { initialDisplay } from "@/app/initial-display";
import { metadataPreview } from "@/app/metadata-preview";
import { PageCopy } from "@/components/shell/page-copy";
import { profileMetadata } from "@/lib/page-metadata";
import { profileHref } from "@/lib/profile-path";
import { profileLookupSchema } from "@/lib/validation/schemas";
import { UserProfileView } from "./profile";

export const dynamic = "force-dynamic";

const loadProfile = cache(async (username: string) => {
  const slug = profileLookupSchema.safeParse(username);
  if (!slug.success) notFound();
  const data = await users.getByUsername(slug.data);
  if (!data) notFound();
  return data;
});

export async function generateMetadata({
  params,
}: PageProps<"/profile/[username]">): Promise<Metadata> {
  const { profile } = await loadProfile((await params).username);
  return profileMetadata(profile, (await initialDisplay()).locale, metadataPreview());
}

export default async function UserProfilePage({ params }: PageProps<"/profile/[username]">) {
  const { profile, tunes } = await loadProfile((await params).username);
  return (
    <main id="body" className="frame subpage" tabIndex={-1}>
      <PageCopy
        path={profileHref(profile.username)}
        profile={{ displayName: profile.displayName, username: profile.username, bio: profile.bio }}
      />
      <UserProfileView key={profile.id} profile={profile} tunes={tunes} />
    </main>
  );
}
