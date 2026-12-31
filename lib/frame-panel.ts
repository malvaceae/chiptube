export function framePanelPosition(
  button: Pick<DOMRect, "right" | "top" | "bottom">,
  panel: Pick<DOMRect, "width" | "height">,
  viewport: {
    width: number;
    height: number;
    safeLeft: number;
    safeRight: number;
    safeBottom: number;
  },
) {
  const gap = 8;
  const above = button.top - gap - panel.height;
  const below = button.bottom + gap;
  const maxTop = viewport.height - panel.height - Math.max(gap, viewport.safeBottom);
  const top = above < gap && below <= maxTop ? below : above;
  const right = Math.min(button.right, viewport.width - Math.max(gap, viewport.safeRight));
  return {
    left: Math.max(gap, viewport.safeLeft, right - panel.width),
    top: Math.max(gap, Math.min(top, maxTop)),
  };
}
