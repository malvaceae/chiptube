import type { Metadata } from "next";
import { initialDisplay } from "@/app/initial-display";
import { metadataPreview } from "@/app/metadata-preview";
import { PageCopy } from "@/components/shell/page-copy";
import { fixedMetadata } from "@/lib/page-metadata";
import { tuneIdFromQuery } from "@/lib/tune-url";
import { StudioWorkspace } from "./workspace";

export async function generateMetadata({ searchParams }: PageProps<"/studio">): Promise<Metadata> {
  const [{ locale }, params] = await Promise.all([initialDisplay(), searchParams]);
  return fixedMetadata("studio", locale, metadataPreview(), "", params.v !== undefined);
}

export default async function StudioPage({ searchParams }: PageProps<"/studio">) {
  const id = tuneIdFromQuery((await searchParams).v);
  return (
    <div className="studioViewport">
      <PageCopy page="studio" path="/studio" />
      <StudioWorkspace key={id ?? undefined} />
    </div>
  );
}
