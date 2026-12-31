import type { WheelEvent } from "react";

export function keepNumberOnWheel(event: WheelEvent<HTMLInputElement>) {
  const input = event.currentTarget;
  if (input !== input.ownerDocument.activeElement || input.readOnly) return;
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
  for (const type of ["keydown", "pointerdown", "paste", "compositionstart", "blur"])
    input.addEventListener(type, restore, { capture: true, signal: controller.signal });
}
