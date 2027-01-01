import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { users } from "cdk-blocks";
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
  return {
    title: profile.displayName + " (@" + profile.username + ")",
    description: profile.bio || "Published MIDI tunes by " + profile.displayName + " on ChipTube.",
  };
}

export default async function UserProfilePage({ params }: PageProps<"/profile/[username]">) {
  const { profile, tunes } = await loadProfile((await params).username);
  return (
    <main id="body" className="frame subpage" tabIndex={-1}>
      <UserProfileView key={profile.id} profile={profile} tunes={tunes} />
    </main>
  );
}
