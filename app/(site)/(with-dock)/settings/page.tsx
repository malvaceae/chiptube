import type { Metadata } from "next";
import { SettingsPanel } from "./settings";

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
  return <SettingsPanel tab={initialTab} />;
}
