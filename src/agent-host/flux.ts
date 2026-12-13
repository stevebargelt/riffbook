// The real speech-to-text adapter: Deepgram Flux over a WebSocket. It owns the socket's
// life (opened on the first audio with a key, opened again after Flux closes it) and
// turns Flux's `TurnInfo` messages into the engine's turn events. Eager end-of-turn is off:
// no `eager_eot_threshold` is sent.

import type { TurnDetection, TurnEvent, TurnEvents } from "../engine/adapters";

/** Flux's cap on an unfinished thought, from the spec's Voice front decisions. */
export const EOT_TIMEOUT_MS = 3_000;
/** Frames kept while the socket opens: 2 s of 80 ms frames. Older ones are dropped. */
const MAX_QUEUED_FRAMES = 25;
/** After a socket closes without opening (a wrong key, no network), the wait before the next try. */
export const RETRY_MS = 5_000;

/** The part of a WebSocket the adapter uses, so a test can stand in for the network. */
export interface FluxSocket {
  readonly readyState: number;
  send(data: string | ArrayBuffer): void;
  close(): void;
}

/** What the socket reports back to the adapter. */
export interface FluxSocketEvents {
  open(): void;
  message(data: unknown): void;
  close(): void;
  error(): void;
}

export type OpenSocket = (url: string, protocols: string[], on: FluxSocketEvents) => FluxSocket;

const OPEN = 1;

export function fluxUrl(detection: TurnDetection): string {
  const params = new URLSearchParams({
    model: "flux-general-en",
    encoding: "linear16",
    sample_rate: "16000",
    eot_threshold: String(detection.eotThreshold),
    eot_timeout_ms: String(EOT_TIMEOUT_MS),
  });
  for (const term of detection.keyterms) params.append("keyterm", term);
  return `wss://api.deepgram.com/v2/listen?${params}`;
}

/** Flux's `TurnInfo` as a turn event, or undefined for anything else. */
export function toTurnEvent(data: unknown): TurnEvent | undefined {
  if (typeof data !== "string") return undefined;
  let message: { type?: unknown; event?: unknown; transcript?: unknown };
  try {
    message = JSON.parse(data) as typeof message;
  } catch {
    return undefined;
  }
  if (message?.type !== "TurnInfo") return undefined;
  const transcript = typeof message.transcript === "string" ? message.transcript : "";
  switch (message.event) {
    case "StartOfTurn":
      return { type: "StartOfTurn" };
    case "Update":
      return { type: "Update", transcript };
    case "EndOfTurn":
      return { type: "EndOfTurn", transcript };
    default:
      return undefined;
  }
}

/**
 * Flux as the engine's TurnEvents. `deepgramKey` is read each time a socket opens, so a
 * key entered mid-sitting is used from the next frame; `keyChanged` closes the old socket.
 */
export function fluxTurnEvents(deps: {
  openSocket: OpenSocket;
  deepgramKey: () => string | undefined;
  log: (message: string) => void;
  /** The clock's time in ms, for the wait after a failed open. */
  now: () => number;
}): TurnEvents & { keyChanged(): void } {
  const handlers = new Set<(event: TurnEvent) => void>();
  let detection: TurnDetection = { eotThreshold: 0.7, keyterms: [] };
  let socket: FluxSocket | undefined;
  let queued: ArrayBuffer[] = [];
  let retryAt = 0;
  /** The words of Flux's turn under way, or undefined between turns. */
  let turnWords: string | undefined;

  const emit = (event: TurnEvent) => {
    if (event.type === "EndOfTurn") turnWords = undefined;
    else turnWords = event.type === "Update" ? event.transcript : (turnWords ?? "");
    for (const handler of handlers) handler(event);
  };

  /** A socket that goes away mid-turn never sends that turn's EndOfTurn, so it ends here. */
  const endTurnUnderWay = () => {
    if (turnWords !== undefined) emit({ type: "EndOfTurn", transcript: turnWords });
  };

  const close = () => {
    const old = socket;
    socket = undefined;
    queued = [];
    old?.close();
    endTurnUnderWay();
  };

  const open = (key: string) => {
    let wasOpen = false;
    const opened: FluxSocket = deps.openSocket(fluxUrl(detection), ["token", key], {
      open: () => {
        wasOpen = true;
        for (const frame of queued.splice(0)) opened.send(frame);
      },
      message: (data) => {
        const turnEvent = toTurnEvent(data);
        if (turnEvent) emit(turnEvent);
      },
      error: () => deps.log("Deepgram Flux: socket error"),
      close: () => {
        if (socket === opened) {
          socket = undefined;
          queued = [];
          if (!wasOpen) {
            retryAt = deps.now() + RETRY_MS;
            deps.log(`Deepgram Flux: could not connect; trying again in ${RETRY_MS / 1000} s`);
          }
          endTurnUnderWay();
        }
      },
    });
    socket = opened;
  };

  return {
    subscribe(handler) {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    sendAudio(frame) {
      if (!socket) {
        if (deps.now() < retryAt) return;
        const key = deps.deepgramKey();
        if (!key) return;
        open(key);
      }
      if (socket!.readyState === OPEN) socket!.send(frame);
      else {
        queued.push(frame);
        if (queued.length > MAX_QUEUED_FRAMES) queued.shift();
      }
    },
    forceEndTurn() {
      if (socket?.readyState === OPEN) socket.send(JSON.stringify({ type: "ForceEndTurn" }));
    },
    configure(next) {
      const keytermsChanged = next.keyterms.join("\n") !== detection.keyterms.join("\n");
      detection = { eotThreshold: next.eotThreshold, keyterms: [...next.keyterms] };
      if (!socket) return;
      // Keyterms go in the URL, so a change opens a new socket on the next frame.
      if (keytermsChanged) return close();
      if (socket.readyState === OPEN) {
        socket.send(JSON.stringify({ type: "Configure", thresholds: { eot_threshold: next.eotThreshold } }));
      } else close();
    },
    keyChanged() {
      retryAt = 0;
      close();
    },
  };
}
