import { cache } from "react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { withAuth } from "aws-cdk-blocks/server";
import { tunes } from "cdk-blocks";
import { initialDisplay } from "@/app/initial-display";
import { metadataPreview } from "@/app/metadata-preview";
import { PageCopy } from "@/components/shell/page-copy";
import { fixedCopy, fixedMetadata, tuneMetadata } from "@/lib/page-metadata";
import { singlePage } from "@/lib/pages";
import { loadTuneSections } from "@/lib/tune-access";
import { tuneIdFromQuery } from "@/lib/tune-url";
import { TunePlayer } from "./player";

const readTune = cache(async (id: string) => {
  const cookie = (await headers()).get("cookie");
  return withAuth(() => tunes.get(id), cookie, { allowAnonymous: true });
});

export async function generateMetadata({ searchParams }: PageProps<"/watch">): Promise<Metadata> {
  const id = tuneIdFromQuery((await searchParams).v);
  const result = id && (await readTune(id));
  if (!result) return fixedCopy("missing", (await initialDisplay()).locale);
  const { tune } = result;
  return tune
    ? tuneMetadata(tune, metadataPreview())
    : fixedMetadata("tuneUnavailable", (await initialDisplay()).locale, metadataPreview());
}

export default async function TunePage({ searchParams }: PageProps<"/watch">) {
  const id = tuneIdFromQuery((await searchParams).v);
  if (!id) notFound();
  const result = await readTune(id);
  if (!result) notFound();

  // 下書きの情報とコメントはブラウザでアカウントを確認した後にだけ取得する。
  const sections = result.tune
    ? await loadTuneSections(tunes.listComments(id, null), tunes.listRelated(id))
    : { comments: null, related: singlePage([]) };
  return (
    <>
      {!result.tune && <PageCopy page="tuneUnavailable" path="/watch" />}
      <TunePlayer key={id} id={id} initialTune={result.tune} {...sections} />
    </>
  );
}
