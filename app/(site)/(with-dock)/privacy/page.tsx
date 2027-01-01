import type { Metadata } from "next";
import { initialDisplay } from "@/app/initial-display";
import { metadataPreview } from "@/app/metadata-preview";
import { PageCopy } from "@/components/shell/page-copy";
import { fixedMetadata } from "@/lib/page-metadata";
import { Policy } from "../policy";

export async function generateMetadata(): Promise<Metadata> {
  const { locale } = await initialDisplay();
  return fixedMetadata("privacy", locale, metadataPreview());
}

export default function PrivacyPage() {
  return (
    <>
      <PageCopy page="privacy" path="/privacy" />
      <Policy page="privacy" />
    </>
  );
}
