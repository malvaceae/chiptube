import type { Metadata } from "next";
import { SettingsPanel } from "@/components/settings-panel";

export const metadata: Metadata = {
  title: "Settings",
};

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const { tab } = await searchParams;
  const initialTab = tab === "likes" || tab === "profile" ? tab : "tunes";

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="space-y-1">
        <p className="font-accent text-xs tracking-wider text-accent">SETTINGS</p>
        <h1 className="text-xl font-semibold tracking-tight text-text">My Tunes &amp; Account</h1>
      </div>
      <SettingsPanel key={initialTab} initialTab={initialTab} />
    </div>
  );
}
