import type { Metadata } from "next";
import { cache } from "react";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { withAuth } from "aws-cdk-blocks/server";
import { idSchema } from "@/lib/validation/schemas";
import { tunes } from "cdk-blocks";
import { RelatedTuneList } from "@/components/related-tune-list";
import { TunePlayer } from "@/components/tune-player";
import { formatDurationMs } from "@/lib/format";

export const dynamic = "force-dynamic";

const getPage = cache(async (id: string) => {
  const parsed = idSchema.safeParse(id);
  if (!parsed.success || parsed.data !== id) return null;
  return withAuth(() => tunes.get(id), (await headers()).get("cookie"), { allowAnonymous: true });
});

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const detail = await getPage(id);
  if (!detail?.tune) {
    return { title: "Tune", robots: { index: false, follow: false } };
  }

  const { tune } = detail;
  const summary = `${tune.author.displayName} · ${tune.bpm} BPM · ${formatDurationMs(tune.durationMs)}`;
  const description = tune.description ? `${summary} — ${tune.description}` : summary;

  const url = "https://chiptu.be/tunes/" + tune.id;
  return {
    title: tune.title,
    alternates: { canonical: url },
    description,
    openGraph: {
      url,
      title: `${tune.title} | ChipTube`,
      description,
      type: "music.song",
    },
  };
}

export default async function TuneDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const detail = await getPage(id);
  if (!detail) notFound();
  const [comments, related] = detail.tune
    ? await Promise.all([tunes.listComments(id, null), tunes.listRelated(id, 8)])
    : [null, []];

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
      <div className="space-y-6 lg:col-span-2">
        <TunePlayer tuneId={id} initialTune={detail.tune} initialComments={comments} />
      </div>

      <div className="lg:col-span-1">
        <RelatedTuneList items={related} />
      </div>
    </div>
  );
}
