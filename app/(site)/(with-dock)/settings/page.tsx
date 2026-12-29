import type { Metadata } from "next";
import { SettingsPanel } from "./settings";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage({ searchParams }: PageProps<"/settings">) {
  const { tab } = await searchParams;
  return <SettingsPanel tab={tab === "likes" || tab === "profile" ? tab : "tunes"} />;
}
