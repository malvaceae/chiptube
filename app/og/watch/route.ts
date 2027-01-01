import { tunes } from "cdk-blocks";
import { formatBpm, formatDurationMs } from "@/lib/format";
import { tuneIdFromQuery } from "@/lib/tune-url";
import { MAX_DISPLAY_NAME_LENGTH, MAX_TITLE_LENGTH } from "@/lib/validation/schemas";
import { commonCard, renderCard } from "../card";

export const dynamic = "force-dynamic";

async function lookup(id: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      // withAuthはCookieを省略しても自動検出するため、匿名のまま直接取得する。
      tunes.get(id),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Tune lookup timed out")), 2000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function GET(request: Request) {
  const id = tuneIdFromQuery(new URL(request.url).searchParams.getAll("v"));
  if (!id) return commonCard();
  try {
    const tune = (await lookup(id))?.tune;
    if (tune?.status !== "published" || tune.id !== id) return commonCard();
    return await renderCard({
      title: tune.title.slice(0, MAX_TITLE_LENGTH),
      subtitle: tune.author.displayName.slice(0, MAX_DISPLAY_NAME_LENGTH),
      left: formatBpm(tune.bpm) + " BPM",
      right: formatDurationMs(tune.durationMs),
    });
  } catch {
    console.warn("ChipTube tune image unavailable");
    return commonCard();
  }
}
