import { tunes } from "cdk-blocks";
import { HomeFeed } from "@/components/home-feed";
import type { TuneSort } from "@/lib/validation/schemas";

export const dynamic = "force-dynamic";

const TRACK_COLORS = [
  "bg-track-1",
  "bg-track-2",
  "bg-track-3",
  "bg-track-4",
  "bg-track-5",
  "bg-track-6",
  "bg-track-7",
  "bg-track-8",
] as const;

export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ sort?: string; q?: string; tag?: string }>;
}) {
  const params = await searchParams;
  const sort: TuneSort = params.sort === "popular" ? "popular" : "latest";
  const query = typeof params.q === "string" ? params.q.trim() : "";
  const tag = typeof params.tag === "string" ? params.tag.trim() : "";

  const result = await tunes.list({
    sort,
    query: query || undefined,
    tag: tag || undefined,
    limit: 24,
    offset: 0,
  });

  return (
    <div className="space-y-6">
      <section className="rounded-panel border border-border bg-surface p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex items-center rounded-control border border-border bg-elevated px-2 py-0.5 font-accent text-[11px] tracking-wider text-accent">
              SMF / SF2
            </span>
            <span className="font-mono text-xs text-text-muted">AUDIO WORKLET SYNTH</span>
          </div>

          <div aria-hidden="true" className="flex items-center gap-1.5">
            {TRACK_COLORS.map((colorClass) => (
              <span key={colorClass} className={`h-2 w-5 rounded-[2px] ${colorClass}`} />
            ))}
          </div>
        </div>

        <div className="mt-4 space-y-1.5">
          <h1 className="text-xl font-semibold tracking-tight text-text sm:text-2xl">
            Play, compose, and share MIDI tunes
          </h1>
          <p className="max-w-2xl text-sm leading-relaxed text-text-muted">
            ChipTube brings browser-based SoundFont playback, MIDI sharing, and a Web MIDI Studio
            into a single workspace.
          </p>
        </div>
      </section>

      <HomeFeed
        key={`${sort}:${query}:${tag}`}
        initialItems={result.items}
        initialHasMore={result.hasMore}
        initialSort={sort}
        initialQuery={query}
        initialTag={tag}
      />
    </div>
  );
}
