import type { Metadata } from "next";
import { initialDisplay } from "@/app/initial-display";
import { t } from "@/lib/i18n";
import { Upload } from "./upload";

export async function generateMetadata(): Promise<Metadata> {
  const { locale } = await initialDisplay();
  return { title: t(locale, "uploadMidiCta") };
}

export default function UploadPage() {
  return (
    <main id="body" className="frame subpage" tabIndex={-1}>
      <Upload />
    </main>
  );
}
