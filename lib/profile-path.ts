export function profileHref(username: string) {
  return "/@" + encodeURIComponent(username);
}
