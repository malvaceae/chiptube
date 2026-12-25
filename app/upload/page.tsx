import type { Metadata } from "next";
import { UploadForm } from "@/components/upload-form";

export const metadata: Metadata = {
  title: "Upload MIDI",
};

export default function UploadPage() {
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="space-y-1">
        <p className="font-accent text-xs tracking-wider text-accent">UPLOAD</p>
        <h1 className="text-xl font-semibold tracking-tight text-text">Upload a MIDI Tune</h1>
      </div>
      <UploadForm />
    </div>
  );
}
