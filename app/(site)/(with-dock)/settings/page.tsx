import type { Metadata } from "next";
import { SettingsPanel } from "./settings";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage({ searchParams }: PageProps<"/settings">) {
  const params = await searchParams;
  const tab = Array.isArray(params.tab) ? params.tab[0] : params.tab;
  return <SettingsPanel tab={tab === "likes" || tab === "profile" ? tab : "tunes"} />;
}
