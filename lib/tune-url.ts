import { idSchema } from "./validation/schemas";

export function tuneIdFromQuery(v: string | string[] | undefined) {
  const id = Array.isArray(v) && v.length === 1 ? v[0] : v;
  const parsed = idSchema.safeParse(id);
  return parsed.success && parsed.data === id ? parsed.data : null;
}

export function watchHref(id: string) {
  return "/watch?v=" + encodeURIComponent(id);
}
