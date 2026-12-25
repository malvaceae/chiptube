import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { users } from "cdk-blocks";
import { UserProfileView } from "@/components/user-profile-view";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ username: string }>;
}): Promise<Metadata> {
  const { username } = await params;
  const data = await users.getByUsername(username);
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
  const data = await users.getByUsername(username);
  if (!data) {
    notFound();
  }

  return <UserProfileView profile={data.profile} tunes={data.tunes} />;
}
