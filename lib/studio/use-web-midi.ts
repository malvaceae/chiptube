"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

export interface MidiDeviceSummary {
  id: string;
  name: string;
}

export interface WebMidiHandlers {
  onNoteOn: (pitch: number, velocity: number) => void;
  onNoteOff: (pitch: number) => void;
}

interface MidiInputLike {
  id: string;
  name?: string | null;
  onmidimessage: ((event: { data: Uint8Array | null }) => void) | null;
}

interface MidiAccessLike {
  inputs: Map<string, MidiInputLike>;
  onstatechange: (() => void) | null;
}

const subscribeNoop = () => () => {};
const getClientWebMidiSupport = () =>
  typeof navigator !== "undefined" && typeof navigator.requestMIDIAccess === "function";
const getServerWebMidiSupport = (): boolean | null => null;

export function useWebMidi(handlers: WebMidiHandlers) {
  const supported = useSyncExternalStore(
    subscribeNoop,
    getClientWebMidiSupport,
    getServerWebMidiSupport,
  );
  const [connected, setConnected] = useState(false);
  const [devices, setDevices] = useState<MidiDeviceSummary[]>([]);
  const [error, setError] = useState<string | null>(null);

  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  }, [handlers]);

  const accessRef = useRef<MidiAccessLike | null>(null);

  const bindInputs = useCallback((access: MidiAccessLike) => {
    const found: MidiDeviceSummary[] = [];
    for (const input of access.inputs.values()) {
      found.push({ id: input.id, name: input.name || "MIDI Input" });
      input.onmidimessage = (event) => {
        const data = event.data;
        if (!data || data.length < 2) return;
        const status = data[0] & 0xf0;
        const pitch = data[1] & 0x7f;
        const velocity = data.length >= 3 ? data[2] & 0x7f : 0;

        if (status === 0x90 && velocity > 0) {
          handlersRef.current.onNoteOn(pitch, velocity);
        } else if (status === 0x80 || (status === 0x90 && velocity === 0)) {
          handlersRef.current.onNoteOff(pitch);
        }
      };
    }
    setDevices(found);
  }, []);

  const connect = useCallback(async () => {
    if (!supported) return;
    setError(null);
    try {
      const access = (await navigator.requestMIDIAccess()) as unknown as MidiAccessLike;
      accessRef.current = access;
      bindInputs(access);
      access.onstatechange = () => bindInputs(access);
      setConnected(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not access MIDI devices.");
    }
  }, [bindInputs, supported]);

  useEffect(() => {
    return () => {
      const access = accessRef.current;
      if (!access) return;
      access.onstatechange = null;
      for (const input of access.inputs.values()) {
        input.onmidimessage = null;
      }
    };
  }, []);

  return {
    supported,
    connected,
    devices,
    error,
    connect,
  };
}
