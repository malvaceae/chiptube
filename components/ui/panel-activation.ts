const enterTriggers = new WeakSet<HTMLButtonElement>();

export function retainPanelEnter(trigger: HTMLButtonElement) {
  enterTriggers.add(trigger);
}

type PanelKeyEvent = Pick<KeyboardEvent, "key"> & {
  currentTarget: HTMLButtonElement;
  nativeEvent: Pick<KeyboardEvent, "isComposing" | "keyCode">;
};

export function preventRepeatEnter(
  event: Pick<KeyboardEvent, "key" | "repeat" | "preventDefault">,
) {
  if (event.repeat && event.key === "Enter") event.preventDefault();
}

export const panelActivation = {
  onKeyDown(event: PanelKeyEvent & Pick<KeyboardEvent, "repeat" | "preventDefault">) {
    if (event.key !== "Enter") return;
    // フォーカスを移す前に、パネルを開くEnterの反復を起点で受け切る。
    event.preventDefault();
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)
      enterTriggers.delete(event.currentTarget);
    else if (!event.repeat) retainPanelEnter(event.currentTarget);
  },
  onBlur(event: { currentTarget: HTMLButtonElement }) {
    enterTriggers.delete(event.currentTarget);
  },
  onKeyUp(event: PanelKeyEvent) {
    if (
      event.key === "Enter" &&
      enterTriggers.delete(event.currentTarget) &&
      !event.nativeEvent.isComposing &&
      event.nativeEvent.keyCode !== 229
    )
      event.currentTarget.click();
  },
};
