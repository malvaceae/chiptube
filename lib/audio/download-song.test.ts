import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_SMF_LIMITS, encodeSmf, parseSmf } from "@/lib/midi";
import { downloadMidi, downloadSong } from "./download-song";
import { PlaybackLoadError } from "./playback-error";
import { oneNote } from "./player-fixture";

const url = "/example.mid";
const data = Uint8Array.from(encodeSmf(oneNote(480)));

describe("MIDI download", () => {
  it("distinguishes interrupted downloads from MIDI parsing failures and retries both", async (t) => {
    const { signal } = new AbortController();
    const disconnection = new TypeError("Interrupted response");
    const stream = new ReadableStream({
      start(controller) {
        controller.error(disconnection);
      },
    });
    const responses = [new Response(stream), new Response(new Uint8Array(18)), new Response(data)];
    t.mock.method(globalThis, "fetch", async () => responses.shift());
    await assert.rejects(
      downloadSong(url, signal),
      (error) =>
        error instanceof PlaybackLoadError &&
        error.source === "network" &&
        error.cause === disconnection,
    );
    await assert.rejects(downloadSong(url, signal), {
      name: "SmfParseError",
      code: "INVALID_HEADER",
    });
    assert.deepEqual(await downloadSong(url, signal), parseSmf(data));
  });

  it("validates a complete file and a streamed file before returning a song", async (t) => {
    const { signal } = new AbortController();
    const responses = [
      new Response(data),
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(data.subarray(0, 5));
            controller.enqueue(data.subarray(5));
            controller.close();
          },
        }),
      ),
      new Response(new Uint8Array(15)),
      new Response(null, { status: 404 }),
    ];
    t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
      assert.equal(input, url);
      assert.equal(init.signal, signal);
      return responses.shift();
    });
    assert.deepEqual(await downloadSong(url, signal), parseSmf(data));
    assert.deepEqual(await downloadSong(url, signal), parseSmf(data));
    await assert.rejects(downloadSong(url, signal), { code: "INVALID_HEADER" });
    await assert.rejects(downloadSong(url, signal), { message: "Failed to download MIDI (404)." });
  });

  it("preserves original bytes for saving and rejects responses without MThd", async (t) => {
    const { signal } = new AbortController();
    const responses = [new Response(data), new Response("<html>error</html>")];
    t.mock.method(globalThis, "fetch", async () => responses.shift());
    assert.deepEqual(await downloadMidi(url, signal), data);
    await assert.rejects(downloadMidi(url, signal), { code: "INVALID_HEADER" });
  });

  it("cancels an oversized response even with an incorrect declared length", async (t) => {
    let cancelled = false;
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(DEFAULT_SMF_LIMITS.maxBytes));
        controller.enqueue(new Uint8Array(1));
      },
      cancel() {
        cancelled = true;
      },
    });
    t.mock.method(
      globalThis,
      "fetch",
      async () => new Response(stream, { headers: { "Content-Length": "1" } }),
    );
    await assert.rejects(downloadSong(url, new AbortController().signal), {
      code: "FILE_TOO_LARGE",
    });
    assert.ok(cancelled);
    assert.equal(stream.locked, false);
  });

  it("aborts the network request and rejects a late response before reading it", async (t) => {
    const controller = new AbortController();
    const late = Promise.withResolvers<Response>();
    let requests = 0;
    t.mock.method(globalThis, "fetch", (_: string, init: RequestInit) => {
      assert.equal(init.signal, controller.signal);
      requests++;
      return late.promise;
    });
    const pending = downloadSong(url, controller.signal);
    controller.abort();
    const response = new Response(data);
    late.resolve(response);
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(response.bodyUsed, false);
    await assert.rejects(downloadSong(url, controller.signal), { name: "AbortError" });
    assert.equal(requests, 1);
  });
});
