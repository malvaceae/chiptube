import type { Metadata } from "next";
import { UploadForm } from "@/components/upload-form";

export const metadata: Metadata = {
  title: "Upload MIDI",
};

export default function UploadPage() {
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <UploadForm />
    </div>
  );
}
