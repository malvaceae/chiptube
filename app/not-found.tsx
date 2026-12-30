"use client";
import { FeedNavigation, useFeedNavigation } from "@/hooks/use-feed-navigation";
import { Header } from "./(site)/header";
import NotFoundMessage from "./(site)/not-found";

export default function NotFound() {
  const navigation = useFeedNavigation();
  return (
    <FeedNavigation value={navigation}>
      <Header home={false} />
      <NotFoundMessage />
    </FeedNavigation>
  );
}
