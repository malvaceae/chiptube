import { useEffectEvent, useLayoutEffect, useRef, type RefObject } from "react";
import { createZoomWheel, zoomScroll, zoomValue, type RollZoom } from "@/lib/studio/grid";

interface Point {
  x: number;
  y: number;
}

export function useRollZoom(
  editorKey: number,
  pane: RefObject<HTMLDivElement | null>,
  keys: RefObject<HTMLFieldSetElement | null>,
  zoom: RollZoom,
  onZoom: (value: RollZoom) => void,
  onScrollLeft: (left: number) => void,
) {
  const previous = useRef(zoom);
  const center = useRef<Point | null>(null);
  const scroll = useRef({ x: 0, y: 0 });
  const residual = useRef({ x: 0, y: 0 });
  function rememberScroll(element: HTMLElement) {
    if (scroll.current.x !== element.scrollLeft) residual.current.x = 0;
    if (scroll.current.y !== element.scrollTop) residual.current.y = 0;
    scroll.current = { x: element.scrollLeft, y: element.scrollTop };
    onScrollLeft(element.scrollLeft);
  }
  const syncScroll = useEffectEvent(rememberScroll);
  const currentZoom = useEffectEvent(() => zoom);

  useLayoutEffect(() => {
    previous.current = currentZoom();
    center.current = null;
    scroll.current = { x: 0, y: 0 };
    residual.current = { x: 0, y: 0 };
  }, [editorKey]);

  useLayoutEffect(() => {
    const element = pane.current;
    const keyboard = keys.current;
    if (!element || !keyboard) return;
    const old = previous.current;
    previous.current = zoom;
    const point = center.current;
    center.current = null;
    if (old.time === zoom.time && old.pitch === zoom.pitch) return;
    const rect = element.getBoundingClientRect();
    const x = point
      ? point.x - rect.left - keyboard.offsetWidth
      : (element.clientWidth - keyboard.offsetWidth) / 2;
    const y = point
      ? point.y - rect.top - keyboard.offsetTop
      : (element.clientHeight - keyboard.offsetTop) / 2;
    const left = zoomScroll(
      scroll.current.x + residual.current.x,
      x,
      zoom.time / old.time,
      element.scrollWidth - element.clientWidth,
    );
    const top = zoomScroll(
      scroll.current.y + residual.current.y,
      y,
      zoom.pitch / old.pitch,
      element.scrollHeight - element.clientHeight,
    );
    element.scrollTo(left, top);
    // scrollイベントを待つと、拡縮直後の1フレームだけ古い範囲の音符と目盛りが描かれる。
    syncScroll(element);
    // ブラウザーがスクロール位置を丸めても拡縮の往復で中心がずれないようにする。
    residual.current = { x: left - element.scrollLeft, y: top - element.scrollTop };
  }, [zoom, pane, keys]);

  const change = useEffectEvent((axis: keyof RollZoom, percent: number, point: Point) => {
    const value = zoomValue(axis, percent);
    if (value === zoom[axis]) return;
    center.current = point;
    onZoom({ ...zoom, [axis]: value });
  });
  useLayoutEffect(() => {
    const element = pane.current!;
    const pointers = new Set<number>();
    let wheelStep: ReturnType<typeof createZoomWheel> | undefined;
    let composing: EventTarget | null = null;
    let first: number | undefined;
    let pinch:
      | { axis: keyof RollZoom; point: Point; distance: number; initial: number }
      | undefined;
    function resetWheel() {
      wheelStep = undefined;
    }
    function wheel(event: WheelEvent) {
      if (
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        !event.cancelable ||
        event.defaultPrevented ||
        pointers.size ||
        pinch ||
        !(event.target instanceof Element) ||
        !event.target.closest(".notes") ||
        (composing && composing === document.activeElement) ||
        document.activeElement?.closest(
          "input:not([type=number],[type=range]),select,textarea,[contenteditable],[popover],dialog",
        )
      )
        return resetWheel();
      if (!event.deltaY && !event.deltaX) return;
      event.preventDefault();
      const axis = event.shiftKey ? "pitch" : "time";
      wheelStep ??= createZoomWheel();
      const step = wheelStep(axis, event);
      if (!step) return;
      change(axis, currentZoom()[axis] + step, {
        x: event.clientX,
        y: event.clientY,
      });
    }
    function down(event: PointerEvent) {
      pointers.add(event.pointerId);
    }
    function up(event: PointerEvent) {
      pointers.delete(event.pointerId);
      if (event.type === "pointercancel") first = undefined;
    }
    function blank(touch: Touch) {
      if (touch.target === element) return true;
      return (
        touch.target instanceof Element &&
        touch.target.closest(".notes") &&
        !touch.target.closest(".block")
      );
    }
    function start(event: TouchEvent) {
      const [a, b] = event.touches;
      if (event.touches.length === 1) {
        first = blank(a) ? a.identifier : undefined;
        return;
      }
      if (
        pinch ||
        event.touches.length !== 2 ||
        first === undefined ||
        (a.identifier !== first && b.identifier !== first) ||
        !blank(a) ||
        !blank(b) ||
        !event.cancelable ||
        event.defaultPrevented
      )
        return;
      const dx = a.clientX - b.clientX,
        dy = a.clientY - b.clientY;
      const distance = Math.hypot(dx, dy);
      if (!distance) return;
      // 1本指はブラウザーに任せ、スクロール開始前の2本目でページ拡大を止める。
      event.preventDefault();
      const axis = Math.abs(dx) >= Math.abs(dy) ? "time" : "pitch";
      pinch = {
        axis,
        distance,
        initial: currentZoom()[axis],
        point: { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 },
      };
      element.addEventListener("touchmove", move, { passive: false });
    }
    function move(event: TouchEvent) {
      if (!pinch) return;
      if (event.cancelable) event.preventDefault();
      if (event.touches.length !== 2) return;
      const [a, b] = event.touches;
      change(
        pinch.axis,
        (pinch.initial * Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)) / pinch.distance,
        pinch.point,
      );
    }
    function end(event: TouchEvent) {
      first = undefined;
      if (!pinch) return;
      if (event.cancelable) event.preventDefault();
      pinch = undefined;
      element.removeEventListener("touchmove", move);
    }
    function reset() {
      resetWheel();
      composing = null;
      first = pinch = undefined;
      pointers.clear();
      element.removeEventListener("touchmove", move);
    }
    const controller = new AbortController();
    const { signal } = controller;
    element.addEventListener("wheel", wheel, { passive: false, signal });
    // 遅いホイールでも同じ操作の間は入力をため、キーを離すか別の操作を始めたら捨てる。
    window.addEventListener("keyup", resetWheel, { signal });
    window.addEventListener("pointerdown", resetWheel, { capture: true, signal });
    element.addEventListener("pointerleave", resetWheel, { signal });
    element.addEventListener("pointerdown", down, { signal });
    window.addEventListener("pointerup", up, { signal });
    window.addEventListener("pointercancel", up, { signal });
    window.addEventListener("blur", reset, { signal });
    window.addEventListener(
      "compositionstart",
      (event) => {
        composing = event.target;
      },
      { signal },
    );
    window.addEventListener(
      "compositionend",
      () => {
        composing = null;
      },
      { signal },
    );
    element.addEventListener("touchstart", start, { passive: false, signal });
    element.addEventListener("touchend", end, { signal });
    element.addEventListener("touchcancel", end, { signal });
    return () => {
      controller.abort();
      reset();
    };
  }, [editorKey, pane]);
  return rememberScroll;
}
