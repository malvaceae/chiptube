import type { KeyboardEvent } from "react";

export function handleDialogKey(
  event: KeyboardEvent<HTMLDialogElement>,
  locked: boolean,
  onDismiss: () => void,
) {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  if (event.repeat || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
    event.preventDefault();
    return;
  }
  // 他の操作を挟まずEscを繰り返すと、Chromiumは親子両方に取消不能なcancelを送る。
  if (!event.currentTarget.parentElement?.closest("dialog[open]")) return;
  event.preventDefault();
  event.stopPropagation();
  if (!locked) onDismiss();
}
