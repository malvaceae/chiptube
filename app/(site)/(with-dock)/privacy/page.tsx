import type { Metadata } from "next";
import { initialDisplay } from "@/app/initial-display";
import { t } from "@/lib/i18n";
import { Policy } from "../policy";

export async function generateMetadata(): Promise<Metadata> {
  const { locale } = await initialDisplay();
  return { title: t(locale, "privacy") };
}

export default function PrivacyPage() {
  return <Policy page="privacy" />;
}
