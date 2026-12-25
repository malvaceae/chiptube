import type { Metadata } from "next";
import { tunes } from "cdk-blocks";
import { RelatedTuneList } from "@/components/related-tune-list";
import { TuneComments } from "@/components/tune-comments";
import { TunePlayer } from "@/components/tune-player";
import { formatDurationMs } from "@/lib/format";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const detail = await tunes.get(id);
  if (!detail) {
    return { title: "Tune" };
  }

  const { tune } = detail;
  const summary = `${tune.author.displayName} · ${tune.bpm} BPM · ${formatDurationMs(tune.durationMs)}`;
  const description = tune.description ? `${summary} — ${tune.description}` : summary;

  return {
    title: tune.title,
    description,
    openGraph: {
      title: `${tune.title} | ChipTube`,
      description,
      type: "music.song",
    },
  };
}

export default async function TuneDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [detail, comments, related] = await Promise.all([
    tunes.get(id),
    tunes.listComments(id),
    tunes.listRelated(id, 8),
  ]);

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
      <div className="space-y-6 lg:col-span-2">
        <TunePlayer tuneId={id} initialTune={detail?.tune ?? null} />

        {detail && (
          <TuneComments
            tuneId={detail.tune.id}
            tuneOwnerId={detail.tune.author.id}
            initialComments={comments}
          />
        )}
      </div>

      <div className="lg:col-span-1">
        <RelatedTuneList items={related} />
      </div>
    </div>
  );
}
