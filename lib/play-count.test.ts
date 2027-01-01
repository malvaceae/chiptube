import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { it, type TestContext } from "node:test";
import { createElement, useLayoutEffect, type ContextType } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { TuneListItem } from "cdk-blocks";
import { PlaybackManager } from "./audio/playback-manager";
import { PlaybackSession } from "./audio/playback-session";
import { mockAudio, oneNote } from "./audio/player-fixture";
import type { WorkletOutboundMessage } from "./audio/protocol";
import { PlayCooldown, trackPlays } from "./play-count";

const tune = { id: "Example_001", author: { id: "author" }, status: "published" } as const;
const other = { ...tune, id: "example_001" };
const current = () => true;
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
const cooldownMs = 30 * 60 * 1000;

function browser(t: TestContext) {
  const values = new Map<string, string>();
  const storage = {
    get length() {
      return values.size;
    },
    key: (i: number) => [...values.keys()][i] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
  const browser = { localStorage: storage };
  const nav: { locks?: unknown } = {};
  for (const [name, value] of Object.entries({ navigator: nav, window: browser })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (before) Object.defineProperty(globalThis, name, before);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  return { values, browser, nav };
}

function playback(t: TestContext, account: string | null = null) {
  const env = browser(t);
  const audio = mockAudio(t);
  audio.workletReady.resolve();
  const manager = new PlaybackManager();
  t.after(() => manager.dispose());
  const player = new PlaybackSession(manager);
  const send = t.mock.fn(async (_id: string) => true);
  const counted = t.mock.fn();
  const tracker = trackPlays(player, new PlayCooldown(), send);
  tracker.setAccount(account, current);
  const load = (seconds: number) =>
    player.load(oneNote(seconds * 960), {
      psgByChannel: new Map([[0, "triangle"]]),
    });
  async function start(item: Parameters<typeof tracker.start>[0] = tune) {
    assert.ok(await player.play());
    tracker.start(item, counted);
    const play = audio.messages.at(-1);
    assert.ok(play?.type === "play");
    return play.playbackId;
  }
  function report(playedSeconds: number, playedSongSeconds: number, ended = false, id?: number) {
    const last = audio.messages.at(-1);
    assert.ok(last && "playbackId" in last);
    const { durationSeconds } = player.getSnapshot();
    audio.port.onmessage?.(
      new MessageEvent("message", {
        data: {
          type: "status",
          playbackId: id ?? last.playbackId,
          playedSeconds,
          playedSongSeconds,
          currentTime: ended ? durationSeconds : playedSongSeconds % durationSeconds,
          durationSeconds,
          playing: !ended,
          ended,
          activeVoices: 0,
        } satisfies WorkletOutboundMessage,
      }),
    );
  }
  return { ...env, player, send, counted, start, load, report };
}

async function mountedPlayer(t: TestContext) {
  // t.afterは登録順に実行されるので、windowを戻す前にアンマウントする。
  let unmount: (() => void) | undefined;
  t.after(() => unmount?.());
  const fixture = playback(t);
  const api = registerHooks({
    resolve(name, context, next) {
      if (name === "cdk-blocks")
        return {
          url: "data:text/javascript,export const users={},authApi={},tunes={}",
          shortCircuit: true,
        };
      return next(name, context);
    },
  });
  t.after(() => api.deregister());
  const { tunes } = await import("cdk-blocks");
  const { CurrentUser } = await import("../hooks/use-current-user");
  const { useRecordPlay } = await import("../hooks/use-record-play");
  Object.assign(tunes, { recordPlay: fixture.send });
  // DOMを描画しないフックでもReactのイベント登録とフォーカス確認にコンテナーが必要。
  const root = createRoot({
    nodeType: 11,
    addEventListener() {},
    ownerDocument: { addEventListener() {}, defaultView: { HTMLIFrameElement: class {} } },
  } as unknown as DocumentFragment);
  unmount = () => root.unmount();
  let record: ReturnType<typeof useRecordPlay>;
  function Probe() {
    const start = useRecordPlay(fixture.player);
    useLayoutEffect(() => {
      record = start;
    });
    return null;
  }
  type Session = NonNullable<ContextType<typeof CurrentUser>>;
  function render(
    id: string | null | undefined,
    problem: Session["problem"] = null,
    signOutVersion = 0,
  ) {
    let committed = false;
    const value = {
      user: id ? { id } : null,
      loading: id === undefined && !problem,
      problem,
      signOutVersion,
      isCurrentAccount: () => committed,
    } as Session;
    flushSync(() => root.render(createElement(CurrentUser, { value }, createElement(Probe))));
    committed = true;
  }
  async function play(item: Parameters<ReturnType<typeof trackPlays>["start"]>[0]) {
    await fixture.load(40);
    assert.ok(await fixture.player.play());
    record(item as TuneListItem, fixture.counted);
  }
  return { ...fixture, render, play };
}

it("tracks starts before identity resolves and waits for an eligible listener even at end", async (t) => {
  const { render, play, report, send, counted } = await mountedPlayer(t);
  render(undefined);
  await play({ ...tune, id: "Pending0001" });
  report(10, 10, true);
  assert.equal(send.mock.callCount(), 0);
  render(null);
  await turn();
  assert.deepEqual(
    send.mock.calls.map((c) => c.arguments),
    [["Pending0001"]],
  );
  assert.equal(counted.mock.callCount(), 1);
});

it("holds progress through a transient refresh and discards it on a different identity", async (t) => {
  const { render, play, report, send } = await mountedPlayer(t);
  render("listener");
  await play({ ...tune, id: "Refresh0001" });
  report(7, 7);
  render(undefined, "sessionFailed");
  report(10, 10);
  assert.equal(send.mock.callCount(), 0);
  render("listener");
  await turn();
  assert.equal(send.mock.callCount(), 1);
  await play({ ...tune, id: "Refresh0002" });
  report(8, 8);
  render(undefined, "sessionFailed");
  report(10, 10);
  render("different");
  report(12, 12);
  await turn();
  assert.equal(send.mock.callCount(), 1);
});

it("drops pending plays on tune replacement, owner confirmation, draft or sign-out", async (t) => {
  const { render, play, report, send } = await mountedPlayer(t);
  render(undefined);
  await play(tune);
  report(10, 10);
  await play(other);
  report(9, 9);
  render("listener");
  await turn();
  assert.equal(send.mock.callCount(), 0);
  report(10, 10);
  await turn();
  assert.deepEqual(
    send.mock.calls.map((c) => c.arguments),
    [[other.id]],
  );
  render(undefined, null, 1);
  await play(tune);
  report(10, 10);
  render(tune.author.id, null, 1);
  await turn();
  render(undefined, null, 2);
  await play({ ...tune, status: "draft" });
  report(10, 10);
  render(null, null, 2);
  await turn();
  render(undefined, "sessionFailed", 2);
  await play(tune);
  report(10, 10);
  render(null, null, 3);
  await turn();
  assert.equal(send.mock.callCount(), 1);
});

it("rechecks identity when the lock arrives during a temporary account failure", async (t) => {
  const { nav, render, play, report, send } = await mountedPlayer(t);
  const grant = Promise.withResolvers<void>();
  nav.locks = {
    async request(_key: string, _options: LockOptions, run: (lock: object) => Promise<boolean>) {
      await grant.promise;
      return run({});
    },
  };
  render("listener");
  await play({ ...tune, id: "Delayed0001" });
  report(10, 10);
  render(undefined, "sessionFailed");
  grant.resolve();
  await turn();
  assert.equal(send.mock.callCount(), 0);
  render("listener");
  await turn();
  assert.equal(send.mock.callCount(), 1);
});

it("releases the tab lock and pending ID after a stalled send and ignores its late success", async (t) => {
  const { nav, values, send, counted, load, start, report, player } = playback(t);
  let locked = false;
  nav.locks = {
    async request(_key: string, _options: LockOptions, run: (lock: object) => Promise<boolean>) {
      assert.equal(locked, false);
      locked = true;
      try {
        return await run({});
      } finally {
        locked = false;
      }
    },
  };
  const old = Promise.withResolvers<boolean>();
  const next = Promise.withResolvers<boolean>();
  send.mock.mockImplementationOnce(() => old.promise);
  await load(40);
  await start();
  report(10, 10);
  t.mock.timers.tick(14999);
  assert.ok(locked);
  t.mock.timers.tick(1);
  await turn();
  assert.equal(locked, false);
  report(30, 30);
  assert.equal(send.mock.callCount(), 1);
  player.pause();
  send.mock.mockImplementationOnce(() => next.promise);
  await start();
  report(10, 10);
  assert.equal(send.mock.callCount(), 2);
  old.resolve(true);
  await turn();
  assert.ok(locked);
  assert.equal(values.size, 0);
  assert.equal(counted.mock.callCount(), 0);
  next.resolve(true);
  await turn();
  assert.equal(values.size, 1);
  assert.equal(counted.mock.callCount(), 1);
});

it("counts 10 real playing seconds across pause, rate changes and seek, once per manual start", async (t) => {
  const { player, send, counted, load, start, report } = playback(t);
  await load(90);
  const old = await start();
  report(4, 8);
  player.pause();
  t.mock.timers.tick(cooldownMs);
  player.seek(87);
  await start();
  player.seek(42);
  report(60, 60, false, old);
  report(5.999, 2.9995);
  assert.equal(send.mock.callCount(), 0);
  report(6, 3);
  await turn();
  assert.deepEqual(
    send.mock.calls.map((call) => call.arguments),
    [[tune.id]],
  );
  assert.equal(counted.mock.callCount(), 1);
  t.mock.timers.tick(cooldownMs);
  report(2000, 1000);
  assert.equal(send.mock.callCount(), 1);
  player.pause();
  await start();
  report(10, 5);
  assert.equal(send.mock.callCount(), 2);
});

it("counts half the tune at higher speed and includes short final reports without crediting jumps", async (t) => {
  const { player, send, load, start, report } = playback(t, "listener");
  await load(24);
  await start();
  report(5.999, 11.998);
  assert.equal(send.mock.callCount(), 0);
  report(6, 12);
  await turn();
  assert.equal(send.mock.callCount(), 1);
  await load(0.025);
  await start(other);
  player.seek(0.024);
  report(0.001, 0.001, true);
  assert.equal(send.mock.callCount(), 1);
  await start(other);
  report(0.025, 0.025, true);
  assert.deepEqual(
    send.mock.calls.map((call) => call.arguments),
    [[tune.id], [other.id]],
  );
});

it("does not submit for zero length or retry during a loop, but permits a genuine replay", async (t) => {
  const { send, counted, load, start, report } = playback(t);
  await load(0);
  await start();
  report(0, 0, true);
  assert.equal(send.mock.callCount(), 0);
  await load(4);
  send.mock.mockImplementationOnce(async () => false);
  await start();
  report(2, 2);
  await turn();
  report(10, 10, true);
  assert.equal(send.mock.callCount(), 1);
  assert.equal(counted.mock.callCount(), 0);
  await start();
  report(2, 2);
  await turn();
  assert.equal(send.mock.callCount(), 2);
  assert.equal(counted.mock.callCount(), 1);
});

it("excludes drafts, own tunes, failed starts and old or partial playback after switching", async (t) => {
  const { player, send, load, start, report } = playback(t, tune.author.id);
  await load(80);
  assert.equal(await player.play(async () => false), false);
  await load(80);
  await start();
  report(10, 10);
  const published = { ...other, author: { id: "another" } };
  await load(80);
  await start({ ...published, status: "draft" });
  report(12, 12);
  await load(80);
  const old = await start(published);
  report(9, 9);
  await load(80);
  await start({ ...published, id: "Separate002" });
  report(13, 13, false, old);
  report(1, 1);
  assert.equal(send.mock.callCount(), 0);
  report(10, 10);
  assert.deepEqual(send.mock.calls[0].arguments, ["Separate002"]);
});

it("keeps a delayed success on its own ID without updating a new selection", async (t) => {
  const { send, counted, load, start, report, values } = playback(t);
  const reply = Promise.withResolvers<boolean>();
  send.mock.mockImplementationOnce(() => reply.promise);
  await load(30);
  await start();
  report(10, 10);
  await load(30);
  await start(other);
  reply.resolve(true);
  await turn();
  assert.equal(counted.mock.callCount(), 0);
  assert.deepEqual([...values.keys()], ["chiptube:play:" + tune.id]);
});

it("shares cooldown from success across players and reloads, prunes only its own expired entries", async (t) => {
  const { values } = browser(t);
  const first = new PlayCooldown();
  const send = t.mock.fn(async () => true);
  const reply = Promise.withResolvers<boolean>();
  const pending = first.record(tune.id, () => reply.promise, current);
  assert.equal(await first.record(tune.id, send, current), false);
  t.mock.timers.tick(5000);
  reply.resolve(true);
  assert.ok(await pending);
  assert.ok(await first.record(other.id, send, current));
  values.set("unrelated", "1");
  values.set("chiptube:play:bad", "invalid");
  t.mock.timers.tick(cooldownMs - 1);
  const reload = new PlayCooldown();
  assert.equal(await reload.record(tune.id, send, current), false);
  assert.equal(values.size, 3);
  t.mock.timers.tick(1);
  assert.ok(await reload.record(tune.id, send, current));
  assert.deepEqual([...values.keys()].sort(), ["chiptube:play:" + tune.id, "unrelated"]);
  assert.equal(send.mock.callCount(), 2);
});

it("uses the same exclusive lock between tabs, checks selection again and never automatically resends", async (t) => {
  const { nav } = browser(t);
  const held = new Set<string>();
  nav.locks = {
    async request(
      key: string,
      options: LockOptions,
      run: (lock: object | null) => Promise<boolean>,
    ) {
      assert.ok(options.ifAvailable);
      if (held.has(key)) return run(null);
      held.add(key);
      await Promise.resolve();
      try {
        return await run({});
      } finally {
        held.delete(key);
      }
    },
  };
  const send = t.mock.fn(async () => true);
  const a = new PlayCooldown();
  const b = new PlayCooldown();
  const first = a.record(tune.id, send, current);
  assert.equal(await b.record(tune.id, send, current), false);
  assert.ok(await first);
  let valid = true;
  const stale = b.record(other.id, send, () => valid);
  valid = false;
  assert.equal(await stale, false);
  assert.equal(send.mock.callCount(), 1);
  t.mock.method(console, "warn", () => {});
  send.mock.mockImplementationOnce(async () => {
    throw new Error("offline");
  });
  assert.equal(await b.record(other.id, send, current), false);
  assert.equal(send.mock.callCount(), 2);
  assert.ok(await a.record(other.id, send, current));
});

it("allows a fresh attempt after false and retains in-page protection when storage and locks are denied", async (t) => {
  const { browser: pageWindow, nav } = browser(t);
  const denied = () => {
    throw new DOMException("denied", "SecurityError");
  };
  Object.defineProperty(pageWindow, "localStorage", { get: denied });
  nav.locks = { request: denied };
  const page = new PlayCooldown();
  const send = t.mock.fn(async () => true);
  send.mock.mockImplementationOnce(async () => false);
  assert.equal(await page.record(tune.id, send, current), false);
  assert.ok(await page.record(tune.id, send, current));
  assert.equal(await page.record(tune.id, send, current), false);
  assert.equal(send.mock.callCount(), 2);
});
