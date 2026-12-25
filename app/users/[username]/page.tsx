import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { users } from "cdk-blocks";
import { TuneCard } from "@/components/tune-card";
import { formatRelativeDate } from "@/lib/format";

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

  const { profile, tunes } = data;

  return (
    <div className="space-y-6">
      <section className="rounded-panel border border-border bg-surface p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl font-semibold tracking-tight text-text">
                {profile.displayName}
              </h1>
              <span className="rounded-control border border-border bg-canvas px-2 py-0.5 font-mono text-xs text-text-muted">
                @{profile.username}
              </span>
            </div>
            <p className="font-mono text-xs text-text-muted">
              JOINED {formatRelativeDate(profile.createdAt)} · {tunes.length}{" "}
              {tunes.length === 1 ? "TUNE" : "TUNES"}
            </p>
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
            Published Tunes
          </h2>
          <span className="font-mono text-xs text-text-muted">{tunes.length}</span>
        </div>

        {tunes.length === 0 ? (
          <div className="rounded-panel border border-border bg-surface px-6 py-10 text-center text-sm text-text-muted">
            No published tunes yet.{" "}
            <Link href="/" className="text-accent hover:underline">
              Explore ChipTube
            </Link>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {tunes.map((tune) => (
              <TuneCard key={tune.id} tune={tune} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
