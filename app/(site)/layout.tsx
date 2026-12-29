"use client";

import type { ReactNode } from "react";
import { FeedNavigation, useFeedNavigation } from "@/hooks/use-feed-navigation";
import { Header } from "./header";

export default function SiteLayout({ children }: { children: ReactNode }) {
  const navigation = useFeedNavigation();
  return (
    <FeedNavigation value={navigation}>
      <Header />
      {children}
    </FeedNavigation>
  );
}
