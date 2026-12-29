import { cache } from "react";
import { profileLookupSchema } from "@/lib/validation/schemas";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { users } from "cdk-blocks";
import { UserProfileView } from "./profile";

export const dynamic = "force-dynamic";

const loadProfile = cache(async (username: string) => {
  const checked = profileLookupSchema.safeParse(username);
  return checked.success ? users.getByUsername(checked.data) : null;
});

export async function generateMetadata({
  params,
}: {
  params: Promise<{ username: string }>;
}): Promise<Metadata> {
  const { username } = await params;
  const data = await loadProfile(username);
  if (!data) {
    return { title: "User Not Found" };
  }
  return {
    title: `${data.profile.displayName} (@${data.profile.username})`,
    description:
      data.profile.bio || `Published MIDI tunes by ${data.profile.displayName} on ChipTube.`,
  };
}

export default async function UserProfilePage({
  params,
}: {
  params: Promise<{ username: string }>;
}) {
  const { username } = await params;
  const data = await loadProfile(username);
  if (!data) {
    notFound();
  }

  return (
    <main id="body" className="frame subpage" tabIndex={-1}>
      <UserProfileView key={data.profile.id} profile={data.profile} tunes={data.tunes} />
    </main>
  );
}
