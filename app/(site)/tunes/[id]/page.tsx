import { cache } from "react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { withAuth } from "aws-cdk-blocks/server";
import { tunes } from "cdk-blocks";
import { formatBpm, formatDurationMs } from "@/lib/format";
import { singlePage } from "@/lib/pages";
import { loadTuneSections } from "@/lib/tune-access";
import { idSchema } from "@/lib/validation/schemas";
import { TunePlayer } from "./player";

type Route = { params: Promise<{ id: string }> };

const readTune = cache(async (id: string) => {
  const parsed = idSchema.safeParse(id);
  if (!parsed.success || parsed.data !== id) return null;
  const cookie = (await headers()).get("cookie");
  return withAuth(() => tunes.get(id), cookie, { allowAnonymous: true });
});

export async function generateMetadata({ params }: Route): Promise<Metadata> {
  const { id } = await params;
  const tune = (await readTune(id))?.tune;
  if (!tune) return { title: "Tune", robots: { index: false, follow: false } };

  const url = "https://chiptu.be/tunes/" + tune.id;
  const summary = `${tune.author.displayName} · ${formatBpm(tune.bpm)} BPM · ${formatDurationMs(tune.durationMs)}`;
  const description = tune.description ? summary + " — " + tune.description : summary;
  return {
    title: tune.title,
    description,
    alternates: { canonical: url },
    openGraph: { type: "music.song", url, title: tune.title + " | ChipTube", description },
  };
}

export default async function TunePage({ params }: Route) {
  const { id } = await params;
  const result = await readTune(id);
  if (!result) notFound();

  // 下書きの情報とコメントはブラウザでアカウントを確認した後にだけ取得する。
  const sections = result.tune
    ? await loadTuneSections(tunes.listComments(id, null), tunes.listRelated(id))
    : { comments: null, related: singlePage([]) };
  return <TunePlayer id={id} initialTune={result.tune} {...sections} />;
}
