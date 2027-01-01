import type { Metadata } from "next";
import { initialDisplay } from "@/app/initial-display";
import { metadataPreview } from "@/app/metadata-preview";
import { PageCopy } from "@/components/shell/page-copy";
import { fixedMetadata } from "@/lib/page-metadata";
import { Upload } from "./upload";

export async function generateMetadata(): Promise<Metadata> {
  const { locale } = await initialDisplay();
  return fixedMetadata("upload", locale, metadataPreview());
}

export default function UploadPage() {
  return (
    <main id="body" className="frame subpage" tabIndex={-1}>
      <PageCopy page="upload" path="/upload" />
      <Upload />
    </main>
  );
}
