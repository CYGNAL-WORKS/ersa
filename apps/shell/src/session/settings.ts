// Core's settings as the window holds them (PROTO-CORE-API, Settings): read on each connection, and changed by merge
// patches. The rail's arrangement, the workbench and Storage's settings each read theirs from the one hook here.

import { useCallback, useRef, useState } from "react";

/** `target` with `patch` merged in, as RFC 7386 gives: objects merge key by key, null removes, anything else replaces. */
export function mergePatch(target: unknown, patch: unknown): unknown {
  const changes = objectOr(patch);
  if (!changes) return patch;
  const out: Record<string, unknown> = { ...objectOr(target) };
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) delete out[key];
    else out[key] = mergePatch(out[key], value);
  }
  return out;
}

/** `value` as a JSON object, or undefined when it is anything else. */
export function objectOr(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** Why the settings could not be read, as the last read failed. A new failure is a new object. */
export interface Unread {
  message: string;
}

/** What `useSettings` gives the settings that read from it. */
export interface Settings {
  /** Core's settings as last read, with each change Core saved and each still on its way merged in; undefined until read. */
  settings: unknown;
  /** Whether no read has ended yet, well or not. */
  reading: boolean;
  /** Why the last read failed; undefined once one succeeds. */
  unread: Unread | undefined;
  /** Core's settings, read on a connection. */
  read(settings: unknown): void;
  /** They could not be read: what was read before stays. */
  readFailed(error: unknown): void;
  /**
   * Sends `patch` to Core, showing it at once. One Core refuses is dropped, so the settings show what Core has, and
   * the promise rejects with why.
   */
  change(patch: object): Promise<void>;
}

/** Core's settings in the window, sent with `save` and with each failure said by `describe`. */
export function useSettings(save: (patch: object) => Promise<unknown>, describe: (error: unknown) => string): Settings {
  // Core's settings, as last read and with every saved change merged in; undefined until first read.
  const [stored, setStored] = useState<{ settings: unknown }>();
  const [unread, setUnread] = useState<Unread>();
  // Whether a read has ended, well or not: a change Core saved before then is no read.
  const [ended, setEnded] = useState(false);
  const [pending, setPending] = useState<{ id: number; patch: object }[]>([]);
  const nextId = useRef(0);
  const settings = pending.reduce((s, p) => mergePatch(s, p.patch), stored?.settings);

  const read = useCallback((settings: unknown) => {
    setStored({ settings });
    setUnread(undefined);
    setEnded(true);
  }, []);
  const readFailed = useCallback(
    (error: unknown) => {
      setUnread({ message: describe(error) });
      setEnded(true);
    },
    [describe],
  );

  const change = useCallback(
    (patch: object) => {
      const id = nextId.current++;
      setPending((p) => [...p, { id, patch }]);
      const settle = () => setPending((p) => p.filter((c) => c.id !== id));
      return save(patch).then(
        () => {
          setStored((s) => ({ settings: mergePatch(s?.settings, patch) }));
          settle();
        },
        (error: unknown) => {
          settle();
          throw describe(error);
        },
      );
    },
    [save, describe],
  );

  return { settings, reading: !ended, unread, read, readFailed, change };
}
