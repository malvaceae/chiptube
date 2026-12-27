// @ts-check

/** @typedef {import("../../lib/audio/protocol").TimelineEvent} TimelineEvent */

const PAGE = 128;

/** @param {TimelineEvent} event */
function replaceableControl(event) {
  switch (event.type) {
    case "pitchBend":
      return 128;
    case "channelPressure":
      return 129;
    case "polyPressure":
      return 130 + event.pitch;
    case "cc":
      // データエントリーやペダルなど、後続の命令に影響する値は省略しない。
      switch (event.controller) {
        case 1:
        case 7:
        case 8:
        case 10:
        case 11:
        case 91:
        case 93:
          return event.controller;
      }
  }
}

/**
 * 無音で制御状態だけを復元する区間では、後の命令で完全に上書きされる値を読み飛ばせる。
 * @param {TimelineEvent[]} events
 */
export function createSeekIndex(events) {
  const end = events.length;
  const overwritten = new Uint32Array(end);
  const pages = new Uint32Array(Math.ceil(end / PAGE));
  if (!end) return { overwritten, pages };

  const modes = new Uint8Array(256);
  const legato = new Uint8Array(4096);
  for (const event of events) {
    if (event.type === "cc" && event.controller >= 124) modes[event.channel >>> 4] = 1;
    if (
      (event.type === "cc" && event.controller === 68) ||
      (event.type === "part" && event.parameter === "mono")
    )
      legato[event.channel] = 1;
  }
  const nextKey = new Uint32Array(4096).fill(end);
  /** @type {Map<number,number>} */
  const controls = new Map();
  for (let i = end - 1; i >= 0; i--) {
    const event = events[i];
    let next = end;
    // モードによって後の命令が無効になるポートは順にたどる。
    if ("channel" in event && !modes[event.channel >>> 4]) {
      const channel = event.channel;
      if ((event.type === "noteOn" || event.type === "noteOff") && !legato[channel]) {
        // ポリでは次の押鍵が直前の鍵とポルタメントの開始鍵をともに置き換える。
        next = nextKey[channel];
        if (event.type === "noteOn" && event.velocity > 0) nextKey[channel] = i;
      } else {
        const id = replaceableControl(event);
        if (id !== undefined) {
          const key = channel * 512 + id;
          next = controls.get(key) ?? end;
          controls.set(key, i);
        }
      }
    }
    overwritten[i] = next;
    const page = Math.floor(i / PAGE);
    pages[page] = Math.max(pages[page], next);
  }
  return { overwritten, pages };
}

/**
 * @param {ReturnType<typeof createSeekIndex>} index
 * @param {number} cursor
 * @param {number} end
 */
export function nextHistoryEvent(index, cursor, end) {
  const { pages, overwritten } = index;
  while (cursor < end) {
    const page = Math.floor(cursor / PAGE);
    if (pages[page] < end) cursor = (page + 1) * PAGE;
    else if (overwritten[cursor] < end) cursor++;
    else break;
  }
  return cursor;
}
