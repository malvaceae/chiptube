import { idSchema, profileLookupSchema } from "./validation/schemas";
import { feedHref, tuneSearch } from "./tune-search";

const feedKey = "chiptube:sign-in:feed";

function feedPath(params: URLSearchParams) {
  const search = tuneSearch(params.get("q") ?? "", params.getAll("tag"));
  if (typeof search === "string") return "/";
  const sort = params.get("sort");
  return feedHref({ ...search, sort: sort === "latest" || sort === "popular" ? sort : undefined });
}

export function takeFeedReturnPath() {
  try {
    const saved = sessionStorage.getItem(feedKey);
    sessionStorage.removeItem(feedKey);
    return saved ? feedPath(new URLSearchParams(saved)) : "/";
  } catch {
    return "/";
  }
}

export function signInReturnPath({ pathname, searchParams }: URL): string {
  if (pathname === "/") {
    const home = feedPath(searchParams);
    if (home === "/") return "/";
    try {
      // 認証先には検索語やタグを渡さず、確定済みの条件だけ同じタブに残す。
      sessionStorage.setItem(feedKey, home.slice(2));
      return "/?resume=feed";
    } catch {
      return "/";
    }
  }
  if (pathname === "/upload" || pathname === "/studio") return pathname;
  if (pathname === "/settings") {
    const tabs = searchParams.getAll("tab");
    const tab = tabs[0];
    return tabs.length === 1 && (tab === "tunes" || tab === "profile" || tab === "likes")
      ? "/settings?tab=" + tab
      : "/settings";
  }
  const [, kind, slug, ...rest] = pathname.split("/");
  if (
    !rest.length &&
    ((kind === "tunes" && idSchema.safeParse(slug).success) ||
      (kind === "users" && profileLookupSchema.safeParse(slug).success))
  )
    return pathname;
  return "/";
}
