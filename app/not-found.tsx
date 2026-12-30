"use client";
import Link from "next/link";
import { FeedNavigation, useFeedNavigation } from "@/hooks/use-feed-navigation";
import { useLocale } from "@/hooks/use-preferences";
import { t } from "@/lib/i18n";
import { Header } from "./(site)/header";

export default function NotFound() {
  const locale = useLocale();
  const navigation = useFeedNavigation();
  return (
    <FeedNavigation value={navigation}>
      <Header home={false} />
      <main id="body" className="frame empty" tabIndex={-1}>
        <h1>{t(locale, "pageMissing")}</h1>
        <Link className="primary" href="/">
          {t(locale, "backToHome")}
        </Link>
      </main>
    </FeedNavigation>
  );
}
