import {
  useCallback,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Icon } from "@/components/ui/icon";
import { useMiniPlayer } from "@/hooks/use-mini-player";
import { useLocale } from "@/hooks/use-preferences";
import type { PlaybackSession } from "@/lib/audio";
import type { TuneDisplay } from "@/lib/audio/tune-display";
import { t } from "@/lib/i18n";
import { Deck, type DeckSettings } from "./deck";
import { Visualizer } from "./visualizer";

interface StageProps {
  viewer: RefObject<HTMLFieldSetElement | null>;
  player: PlaybackSession;
  display: TuneDisplay | null;
  duration: number;
  muted: ReadonlySet<number>;
  settings: DeckSettings;
  setSettings: (settings: DeckSettings) => void;
  full: boolean;
  setFull: (full: boolean) => void;
  onToggle: () => void;
  failure: ReactNode;
}

export function Stage({
  viewer,
  player,
  display,
  duration,
  muted,
  settings,
  setSettings,
  full,
  setFull,
  onToggle,
  failure,
}: StageProps) {
  const locale = useLocale();
  const { volume } = useMiniPlayer();
  const state = useSyncExternalStore<"cancelStart" | "pause" | "play" | "loading" | null>(
    player.subscribe,
    () => {
      const { playing, starting, ready, error } = player.getSnapshot();
      if (!ready && !starting) return error ? null : "loading";
      return starting ? "cancelStart" : playing ? "pause" : "play";
    },
    () => "loading",
  );
  const playing = state === "pause";
  const disabled = state === null || state === "loading";
  const scrollBeforeFull = useRef<number | null>(null);

  function toggleFull() {
    // 拡大すると文書が短くなり、描画前でもスクロール位置が詰まる。
    if (!full) scrollBeforeFull.current = window.scrollY;
    setFull(!full);
  }

  const reveal = useRef(false);
  const timer = useRef<number>(undefined);

  const wake = useCallback(() => {
    clearTimeout(timer.current);
    const el = viewer.current;
    const deck = el?.querySelector<HTMLDivElement>(".deck");
    if (!el || !deck) return;
    el.classList.remove("asleep");
    deck.inert = false;
    if (!playing || !el.classList.contains("over")) return;
    timer.current = window.setTimeout(() => {
      if (!el.isConnected || document.querySelector(":popover-open,dialog[open]")) return;
      if (
        deck.matches(":has([data-seek-gesture], :focus-visible:not([data-pointer-seek]))") ||
        (deck.matches(":hover") && matchMedia("(hover:hover)").matches)
      )
        return;
      el.classList.add("asleep");
      deck.inert = true;
    }, 2400);
  }, [playing, viewer]);

  function wakeAfterSeek(event: PointerEvent<HTMLFieldSetElement>) {
    if ((event.target as Element).closest(".scrollSeek")) wake();
  }

  useLayoutEffect(() => {
    if (!full) return;
    const el = viewer.current!;
    const deck = el.querySelector<HTMLDivElement>(".deck")!;
    const seek = deck.querySelector<HTMLDivElement>(".seek");
    const stage = el.querySelector<HTMLDivElement>(".stage")!;
    function adapt() {
      const deckRect = deck.getBoundingClientRect();
      const bottom = parseFloat(getComputedStyle(el).getPropertyValue("--safe-bottom"));
      const over = window.innerHeight < (window.innerWidth * 9) / 16 + deckRect.height + bottom;
      const changed = el.classList.contains("over") !== over;
      if (changed) el.classList.toggle("over", over);
      const icon = over ? el.querySelector<SVGSVGElement>(".centerplay svg") : null;
      let coverCenter = false;
      if (icon) {
        const iconRect = icon.getBoundingClientRect();
        const box = changed ? deck.getBoundingClientRect() : deckRect;
        const seekRect = seek?.getBoundingClientRect();
        const top = seekRect ? Math.min(box.top, seekRect.top) : box.top;
        const end = seekRect ? Math.max(box.bottom, seekRect.bottom) : box.bottom;
        const left = seekRect ? Math.min(box.left, seekRect.left) : box.left;
        const right = seekRect ? Math.max(box.right, seekRect.right) : box.right;
        coverCenter =
          top < iconRect.bottom &&
          end > iconRect.top &&
          left < iconRect.right &&
          right > iconRect.left;
      }
      el.classList.toggle("coverCenter", coverCenter);
      wake();
    }
    adapt();
    const resize = new ResizeObserver(adapt);
    resize.observe(deck);
    resize.observe(stage);
    window.addEventListener("resize", adapt);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", adapt);
      clearTimeout(timer.current);
      el.classList.remove("over", "coverCenter", "asleep");
      deck.inert = false;
    };
  }, [wake, full, viewer]);

  useLayoutEffect(() => {
    if (!full) {
      if (scrollBeforeFull.current !== null) {
        window.scrollTo({ top: scrollBeforeFull.current, behavior: "instant" });
        scrollBeforeFull.current = null;
      }
      return;
    }
    const el = viewer.current!;
    const disabled = document.querySelectorAll<HTMLElement>(
      ".skip:not([inert]),header.top:not([inert]),.view.full .focusCol > :not(.viewer,[inert]),.view.full .related:not([inert])",
    );
    for (const item of disabled) item.inert = true;
    if (!el.contains(document.activeElement))
      el.querySelector<HTMLButtonElement>(".centerplay:enabled, .expBtn")?.focus({
        preventScroll: true,
      });

    function escape(event: globalThis.KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        document.querySelector(":popover-open,dialog[open]")
      )
        return;
      event.preventDefault();
      setFull(false);
      el.querySelector<HTMLButtonElement>(".expBtn")?.focus({ preventScroll: true });
    }

    document.addEventListener("keydown", escape);
    return () => {
      for (const item of disabled) item.inert = false;
      document.removeEventListener("keydown", escape);
    };
  }, [full, setFull, display, viewer]);

  function revealCenterPlay(el: HTMLFieldSetElement) {
    // 標準のスクロールとボタンの描画が済んでから、見えていない分だけ位置を補正する。
    requestAnimationFrame(() => {
      const button = el.querySelector(".centerplay:focus-visible");
      if (!button || document.activeElement !== button || el.closest(".view.full")) return;
      const icon = button.querySelector("svg")?.getBoundingClientRect();
      if (!icon) return;
      const top = document.querySelector("header.top")?.getBoundingClientRect().bottom ?? 0;
      const bottom = document.documentElement.clientHeight;
      if (icon.top < top) window.scrollBy(0, -Math.ceil(top - icon.top));
      else if (icon.bottom > bottom) window.scrollBy(0, Math.ceil(icon.bottom - bottom));
    });
  }

  function keydown(event: KeyboardEvent<HTMLFieldSetElement>) {
    wake();
    if (
      !full &&
      event.key === "Tab" &&
      !event.defaultPrevented &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !(event.target as Element).closest(".centerplay")
    ) {
      revealCenterPlay(event.currentTarget);
    }
    if (
      event.key === "Enter" &&
      event.repeat &&
      (event.target as Element).matches(".centerplay, .transport")
    ) {
      event.preventDefault();
      return;
    }
    if (
      event.target !== event.currentTarget ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey
    )
      return;
    const key = event.key.toLowerCase();
    if (![" ", "m", "f", "arrowright", "arrowleft"].includes(key)) return;
    event.preventDefault();
    if (key === "arrowleft" || key === "arrowright") {
      player.seek(player.getSnapshot().currentTime + (key === "arrowright" ? 5 : -5));
    } else if (!event.repeat) {
      if (key === "m") volume.toggle();
      else if (key === "f") toggleFull();
      else if (!disabled) onToggle();
      event.currentTarget.focus({ preventScroll: true });
    }
  }

  const label = t(locale, state ?? "play");
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- プレイヤー本体にフォーカスがあるときだけ再生用のキーを処理する。
    <fieldset
      className="viewer"
      ref={viewer}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- 各ボタンの標準操作と再生用のキー操作を別のTab位置にする。
      tabIndex={0}
      aria-label={t(locale, "playControls")}
      aria-keyshortcuts="Space ArrowLeft ArrowRight M F"
      onKeyDown={keydown}
      onFocusCapture={wake}
      onPointerMove={(event) => {
        if (event.pointerType === "mouse") wake();
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse" && !event.currentTarget.classList.contains("asleep"))
          wake();
      }}
      onPointerDownCapture={(event) => {
        reveal.current = event.currentTarget.classList.contains("asleep");
        if (!reveal.current) wake();
      }}
      onPointerUp={wakeAfterSeek}
      onPointerCancel={wakeAfterSeek}
      onClickCapture={(event) => {
        // 非表示中の最初のタップでは再生を切り替えず、操作欄だけを戻す。
        if (event.detail > 0 && reveal.current && (event.target as Element).closest(".stage")) {
          event.preventDefault();
          event.stopPropagation();
        }
        reveal.current = false;
        wake();
      }}
    >
      <div className="stage">
        <Visualizer
          player={player}
          display={display}
          muted={muted}
          frameRate={settings.frameRate}
          playing={playing}
          showHud={!failure}
          full={full}
        />
        <button
          type="button"
          className={playing ? "centerplay on" : "centerplay"}
          title={label}
          aria-busy={state === "loading" || state === "cancelStart"}
          disabled={disabled}
          onClick={onToggle}
        >
          <span className="sr">{label}</span>
          {!playing && <Icon name={state === "cancelStart" ? "close" : "play"} size={32} />}
        </button>
        {failure && <div className="hud">{failure}</div>}
      </div>
      <Deck
        player={player}
        duration={duration}
        settings={settings}
        setSettings={setSettings}
        full={full}
        toggleFull={toggleFull}
        onToggle={(event) => {
          const keyboardPause =
            playing && event.detail === 0 && event.currentTarget.matches(":focus-visible");
          onToggle();
          const el = viewer.current;
          if (!el) return;
          el.querySelector<HTMLButtonElement>(".centerplay")?.focus({ preventScroll: true });
          if (!full && keyboardPause) revealCenterPlay(el);
        }}
        wake={wake}
      />
    </fieldset>
  );
}
