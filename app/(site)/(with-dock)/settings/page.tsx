import type { Metadata } from "next";
import { initialDisplay } from "@/app/initial-display";
import { metadataPreview } from "@/app/metadata-preview";
import { PageCopy } from "@/components/shell/page-copy";
import { fixedMetadata } from "@/lib/page-metadata";
import { SettingsPanel } from "./settings";

export async function generateMetadata(): Promise<Metadata> {
  const { locale } = await initialDisplay();
  return fixedMetadata("settings", locale, metadataPreview());
}

export default async function SettingsPage({ searchParams }: PageProps<"/settings">) {
  const params = await searchParams;
  const tab = Array.isArray(params.tab) ? params.tab[0] : params.tab;
  return (
    <>
      <PageCopy page="settings" path="/settings" />
      <SettingsPanel tab={tab === "likes" || tab === "profile" ? tab : "tunes"} />
    </>
  );
}
