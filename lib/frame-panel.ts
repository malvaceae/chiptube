export function framePanelPosition(
  button: Pick<DOMRect, "right" | "top" | "bottom">,
  panel: Pick<DOMRect, "width" | "height">,
  viewport: Pick<DOMRect, "width" | "height">,
) {
  const gap = 8;
  const above = button.top - gap - panel.height;
  const below = button.bottom + gap;
  const maxTop = viewport.height - panel.height - gap;
  const top = above < gap && below <= maxTop ? below : above;
  const right = Math.min(button.right, viewport.width - gap);
  return {
    left: Math.max(gap, right - panel.width),
    top: Math.max(gap, Math.min(top, maxTop)),
  };
}
