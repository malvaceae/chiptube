import { cookies } from "next/headers";
import { DISPLAY_COOKIE, preferences } from "@/components/shell/preferences";

export async function initialDisplay() {
  const hint = (await cookies()).get(DISPLAY_COOKIE)?.value;
  const [language, mode, resolved] = hint?.split(".") ?? [];
  const { locale, theme } = preferences(language, mode);
  const color = theme === "system" ? (resolved === "light" ? "light" : "dark") : theme;
  return { locale, theme, color } as const;
}
