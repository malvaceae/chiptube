import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createElement, StrictMode, useLayoutEffect, type ContextType } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

test("watch visit marks only the first committed detail open for each destination", async (t) => {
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
  const { useWatchVisit } = await import("../hooks/use-watch-visit");
  const { loadTuneSong } = await import("../components/playback/tune-session");
  const open = t.mock.fn(async (..._args: unknown[]) => null);
  Object.assign(tunes, { open });
  const location = new URL("https://example.test");
  const browser = Object.assign(new EventTarget(), { location });
  const page = { visibilityState: "visible", prerendering: false };
  Object.assign(globalThis, { window: browser, document: page });
  const root = createRoot({
    nodeType: 11,
    addEventListener() {},
    ownerDocument: { addEventListener() {}, defaultView: { HTMLIFrameElement: class {} } },
  } as unknown as DocumentFragment);
  t.after(async () => {
    root.unmount();
    // Reactのスケジューラーはアンマウント後のタスクでもwindow.eventを読む。
    await setImmediate();
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "document");
  });
  let take: ReturnType<typeof useWatchVisit>;
  function Probe({ destination }: { destination: string }) {
    const visit = useWatchVisit(destination);
    useLayoutEffect(() => {
      take = visit;
    });
    return null;
  }
  type Session = NonNullable<ContextType<typeof CurrentUser>>;
  function render(
    destination: string,
    account: string | null = null,
    problem: Session["problem"] = null,
  ) {
    const value = {
      user: account ? { id: account } : null,
      loading: false,
      problem,
      isCurrentAccount: () => true,
    } as Session;
    location.href = "https://example.test" + destination;
    const probe = createElement(Probe, { destination });
    flushSync(() =>
      root.render(createElement(StrictMode, null, createElement(CurrentUser, { value }, probe))),
    );
  }
  async function check(id: string, marked: boolean, account: string | null = null) {
    await assert.rejects(
      loadTuneSong(id, new AbortController().signal, account, undefined, take),
      /Tune not found/,
    );
    assert.deepEqual(
      open.mock.calls.at(-1)?.arguments,
      marked ? [id, account, "watch"] : [id, account],
    );
  }
  const first = "/watch?v=one";
  render(first);
  const controller = new AbortController();
  const stale = loadTuneSong("one", controller.signal, null, undefined, take!);
  controller.abort();
  await assert.rejects(stale, { name: "AbortError" });
  assert.equal(open.mock.callCount(), 0);
  await assert.rejects(loadTuneSong("one", new AbortController().signal, null), /Tune not found/);
  assert.deepEqual(open.mock.calls.at(-1)?.arguments, ["one", null]);
  await check("one", true);
  await check("one", false);
  browser.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: false }));
  await check("one", false);
  browser.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  await check("one", true);
  await check("one", false);
  render(first, "listener");
  await check("one", false, "listener");
  render("/watch?v=two", "listener");
  await check("one", false, "listener");
  await check("two", true, "listener");
  render(first);
  await check("one", true);
  for (const url of ["/upload", "/watch?v=one&v=one", "/watch?v=two"]) {
    render("/");
    render(first);
    location.href = "https://example.test" + url;
    await check("one", false);
    render(first);
    await check("one", false);
  }
  render("/watch?v=two", null, "sessionFailed");
  await check("two", false);
  render("/watch?v=two");
  await check("two", false);
  page.visibilityState = "hidden";
  render(first);
  await check("one", false);
  page.visibilityState = "visible";
  page.prerendering = true;
  render("/watch?v=two");
  await check("two", false);
});
