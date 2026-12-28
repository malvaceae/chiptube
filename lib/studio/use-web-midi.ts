"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { MidiInputKeys, type MidiInputHandler } from "./midi-input";

export interface MidiDeviceSummary {
  id: string;
  name: string;
}

const subscribeNoop = () => () => {};
const getClientWebMidiSupport = () =>
  typeof navigator !== "undefined" && typeof navigator.requestMIDIAccess === "function";
const getServerWebMidiSupport = (): boolean | null => null;

export function useWebMidi(press: MidiInputHandler) {
  const supported = useSyncExternalStore(
    subscribeNoop,
    getClientWebMidiSupport,
    getServerWebMidiSupport,
  );
  const [connected, setConnected] = useState(false);
  const [devices, setDevices] = useState<MidiDeviceSummary[]>([]);
  const [error, setError] = useState<string | null>(null);

  const pressRef = useRef(press);
  useLayoutEffect(() => {
    pressRef.current = press;
  }, [press]);

  const accessRef = useRef<MIDIAccess | null>(null);
  const inputsRef = useRef(new Map<MIDIInput, MidiInputKeys>());
  const requestId = useRef<symbol | null>(null);

  const bindInputs = useCallback((access: MIDIAccess) => {
    const inputs = inputsRef.current;
    for (const [input, keys] of inputs) {
      if (access.inputs.get(input.id) === input && input.state !== "disconnected") continue;
      input.onmidimessage = null;
      keys.releaseAll();
      inputs.delete(input);
    }
    const found: MidiDeviceSummary[] = [];
    for (const input of access.inputs.values()) {
      if (input.state === "disconnected") continue;
      found.push({ id: input.id, name: input.name || "MIDI Input" });
      if (inputs.has(input)) continue;
      const keys = new MidiInputKeys();
      inputs.set(input, keys);
      input.onmidimessage = (event) => keys.receive(event.data, pressRef.current, event.timeStamp);
    }
    setDevices(found);
  }, []);

  const connect = useCallback(async () => {
    if (!supported) return;
    const id = Symbol();
    requestId.current = id;
    setError(null);
    try {
      const access = await navigator.requestMIDIAccess();
      if (id !== requestId.current) return;
      if (accessRef.current) accessRef.current.onstatechange = null;
      accessRef.current = access;
      bindInputs(access);
      access.onstatechange = () => bindInputs(access);
      setConnected(true);
    } catch (err: unknown) {
      if (id !== requestId.current) return;
      setError(err instanceof Error ? err.message : "Could not access MIDI devices.");
    }
  }, [bindInputs, supported]);

  useEffect(() => {
    const inputs = inputsRef.current;
    return () => {
      requestId.current = null;
      if (accessRef.current) accessRef.current.onstatechange = null;
      accessRef.current = null;
      for (const [input, keys] of inputs) {
        input.onmidimessage = null;
        keys.releaseAll();
      }
      inputs.clear();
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
