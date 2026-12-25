import type { Metadata } from "next";
import { tunes } from "cdk-blocks";
import { TuneCard } from "@/components/tune-card";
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
    tunes.listRelated(id, 4),
  ]);

  return (
    <div className="space-y-6">
      <TunePlayer tuneId={id} initialTune={detail?.tune ?? null} />

      {detail && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="lg:col-span-2">
            <TuneComments
              tuneId={detail.tune.id}
              tuneOwnerId={detail.tune.author.id}
              initialComments={comments}
            />
          </div>

          <aside aria-labelledby="related-heading" className="space-y-3">
            <h2 id="related-heading" className="text-sm font-semibold text-text">
              Related Tunes
            </h2>
            {related.length === 0 ? (
              <div className="rounded-panel border border-border bg-surface p-4 text-xs text-text-muted">
                No related tunes yet.
              </div>
            ) : (
              <div className="space-y-3">
                {related.map((item) => (
                  <TuneCard key={item.id} tune={item} />
                ))}
              </div>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
