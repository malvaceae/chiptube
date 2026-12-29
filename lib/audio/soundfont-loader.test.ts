import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { makeSf2 } from "@/lib/sf2/fixture";
import { SoundFontLoader } from "./soundfont-loader";

function setup(t: TestContext) {
  const requests: {
    signal?: AbortSignal | null;
    response: ReturnType<typeof Promise.withResolvers<Response>>;
  }[] = [];
  t.mock.method(globalThis, "fetch", (url: string, init?: RequestInit) => {
    assert.match(url, /^\/soundfonts\/[^/]+\.sf2$/);
    const response = Promise.withResolvers<Response>();
    requests.push({ signal: init?.signal, response });
    return response.promise;
  });
  const loader = new SoundFontLoader();
  const file = "0000.sf2";
  return { loader, requests, file, data: () => new Response(Uint8Array.from(makeSf2())) };
}

describe("SoundFont requests", { timeout: 5000 }, () => {
  it("keeps a shared fetch alive for another consumer and cancels unused work", async (t) => {
    const { loader, requests, file, data } = setup(t);
    const controller = new AbortController();
    const song = loader.loadMany([file, file, "0001.sf2"], controller.signal);
    const key = loader.load(file);
    assert.equal(requests.length, 2);
    controller.abort();
    await assert.rejects(song, { name: "AbortError" });
    assert.equal(requests[0].signal?.aborted, false);
    assert.equal(requests[1].signal?.aborted, true);
    requests[0].response.resolve(data());
    const bank = await key;
    assert.equal(await loader.load(file), bank);
    assert.equal(requests.length, 2);
  });

  it("does not cache a cancelled response or drop its replacement on late completion", async (t) => {
    const { loader, requests, file, data } = setup(t);
    const controller = new AbortController();
    const song = loader.loadMany([file], controller.signal);
    controller.abort();
    const retry = loader.load(file);
    assert.equal(requests.length, 2);
    requests[0].response.resolve(data());
    await assert.rejects(song, { name: "AbortError" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const live = loader.load(file);
    requests[1].response.resolve(data());
    assert.equal(await retry, await live);
    assert.equal(requests.length, 2);
  });

  it("aborts sibling requests on failure and lets the cancelled file be requested again", async (t) => {
    const { loader, requests, file, data } = setup(t);
    const task = loader.loadMany([file, "0001.sf2"], new AbortController().signal);
    requests[1].response.resolve(new Response(null, { status: 503 }));
    await assert.rejects(task, /503/);
    assert.equal(requests[0].signal?.aborted, true);
    const retry = loader.load(file);
    requests[2].response.resolve(data());
    assert.ok((await retry).sampleData.length > 0);
  });

  it("cancels a pending batch on disposal and skips a pre-cancelled batch", async (t) => {
    const { loader, requests, file } = setup(t);
    const cancelled = new AbortController();
    cancelled.abort();
    await assert.rejects(loader.loadMany([file], cancelled.signal), { name: "AbortError" });
    assert.equal(requests.length, 0);
    const pending = loader.load(file);
    loader.dispose();
    assert.equal(requests[0].signal?.aborted, true);
    requests[0].response.resolve(new Response(null, { status: 404 }));
    await assert.rejects(pending, { name: "AbortError" });
  });
});
