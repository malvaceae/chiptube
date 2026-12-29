import { idSchema, profileLookupSchema } from "./validation/schemas";

export function signInReturnPath({ pathname, searchParams }: URL): string {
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
