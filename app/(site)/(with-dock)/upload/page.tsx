import type { Metadata } from "next";
import { Upload } from "./upload";

export const metadata: Metadata = { title: "Upload MIDI" };

export default function UploadPage() {
  return (
    <main id="body" className="frame subpage" tabIndex={-1}>
      <Upload />
    </main>
  );
}
