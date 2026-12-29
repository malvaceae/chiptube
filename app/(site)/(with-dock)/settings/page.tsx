import type { Metadata } from "next";
import { initialDisplay } from "@/app/initial-display";
import { t } from "@/lib/i18n";
import { SettingsPanel } from "./settings";

export async function generateMetadata(): Promise<Metadata> {
  const { locale } = await initialDisplay();
  return { title: t(locale, "navSettings") };
}

export default async function SettingsPage({ searchParams }: PageProps<"/settings">) {
  const params = await searchParams;
  const tab = Array.isArray(params.tab) ? params.tab[0] : params.tab;
  return <SettingsPanel tab={tab === "likes" || tab === "profile" ? tab : "tunes"} />;
}
