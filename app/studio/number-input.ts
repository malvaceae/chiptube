import type { WheelEvent } from "react";

export function keepNumberOnWheel(event: WheelEvent<HTMLInputElement>) {
  const input = event.currentTarget;
  if (input !== input.ownerDocument.activeElement || input.readOnly) return;
  const view = input.ownerDocument.defaultView;
  if (view?.CSS.supports("selector(input::-webkit-inner-spin-button)")) {
    // ChromiumではreadOnlyの間にIMEの確定が届かないため、増減ボタンだけを隠す。
    if (input.hasAttribute("data-wheel-scroll")) return;
    input.setAttribute("data-wheel-scroll", "");
    void view.getComputedStyle(input).display;
    // 伝播中のスタイル再計算を待ち、次のクリックに間に合うように戻す。伝播が止まった場合は描画前に戻す。
    const restoreSpinner = () => {
      view.removeEventListener("wheel", restoreSpinner);
      view.cancelAnimationFrame(frame);
      input.removeAttribute("data-wheel-scroll");
    };
    const frame = view.requestAnimationFrame(restoreSpinner);
    view.addEventListener("wheel", restoreSpinner, { passive: true });
    return;
  }
  // ホイールの既定動作が終わるまで増減だけを止め、スクロールとズームはブラウザーに任せる。
  input.readOnly = true;
  const controller = new AbortController();
  function restore() {
    input.readOnly = false;
    controller.abort();
    clearTimeout(timer);
  }
  // タイマーより先に次の入力やフォーカス移動が届くことがある。
  const timer = setTimeout(restore, 0);
  for (const type of ["keydown", "pointerdown", "paste", "beforeinput", "compositionstart", "blur"])
    input.addEventListener(type, restore, { capture: true, signal: controller.signal });
}
