import { describe, expect, it } from "vitest";
import type { TurnEvent } from "../engine/adapters";
import { fluxTurnEvents, fluxUrl, type FluxSocket, type FluxSocketEvents } from "./flux";

// A stand-in for Deepgram's WebSocket, the network boundary: it records what is sent.
class StubSocket implements FluxSocket {
  readyState = 0;
  sent: Array<string | ArrayBuffer> = [];
  closed = false;

  constructor(
    readonly url: string,
    readonly protocols: string[],
    private readonly on: FluxSocketEvents,
  ) {}

  send(data: string | ArrayBuffer): void {
    this.sent.push(data);
  }
  close(): void {
    this.closed = true;
    this.readyState = 3;
    this.on.close();
  }
  opens(): void {
    this.readyState = 1;
    this.on.open();
  }
  says(message: object | string): void {
    this.on.message(typeof message === "string" ? message : JSON.stringify(message));
  }
}

function setUp(options: { key?: string } = { key: "dg-key" }) {
  const sockets: StubSocket[] = [];
  const state = { key: options.key, now: 0 };
  const flux = fluxTurnEvents({
    openSocket: (url, protocols, on) => {
      const socket = new StubSocket(url, protocols, on);
      sockets.push(socket);
      return socket;
    },
    deepgramKey: () => state.key,
    log: () => {},
    now: () => state.now,
  });
  const events: TurnEvent[] = [];
  flux.subscribe((event) => events.push(event));
  return { flux, sockets, events, state };
}

const frame = () => new ArrayBuffer(2_560);
const json = (sent: Array<string | ArrayBuffer>) =>
  sent.filter((s): s is string => typeof s === "string").map((s): unknown => JSON.parse(s));

describe("Deepgram Flux adapter", () => {
  it("asks Flux for 16 kHz linear16 with the end-of-turn settings and keyterms", () => {
    const url = new URL(fluxUrl({ eotThreshold: 0.7, keyterms: ["Riffbook", "PWHL"] }));

    expect(url.origin + url.pathname).toBe("wss://api.deepgram.com/v2/listen");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      model: "flux-general-en",
      encoding: "linear16",
      sample_rate: "16000",
      eot_threshold: "0.7",
      eot_timeout_ms: "3000",
    });
    expect(url.searchParams.getAll("keyterm")).toEqual(["Riffbook", "PWHL"]);
    expect(url.searchParams.has("eager_eot_threshold")).toBe(false);
  });

  it("opens no socket without a key", () => {
    const { flux, sockets } = setUp({});

    flux.sendAudio(frame());

    expect(sockets).toEqual([]);
  });

  it("opens the socket on the first frame with the key as its token, sending frames held while it opened", () => {
    const { flux, sockets } = setUp();
    const first = frame();
    const second = frame();

    flux.sendAudio(first);
    flux.sendAudio(second);
    sockets[0]!.opens();
    const third = frame();
    flux.sendAudio(third);

    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.protocols).toEqual(["token", "dg-key"]);
    expect(sockets[0]!.sent).toEqual([first, second, third]);
  });

  it("turns Flux TurnInfo messages into turn events and ignores the rest", () => {
    const { flux, sockets, events } = setUp();
    flux.sendAudio(frame());
    const socket = sockets[0]!;
    socket.opens();

    socket.says({ type: "Connected", request_id: "r" });
    socket.says({ type: "TurnInfo", event: "StartOfTurn", transcript: "" });
    socket.says({ type: "TurnInfo", event: "Update", transcript: "hello" });
    socket.says({ type: "TurnInfo", event: "EagerEndOfTurn", transcript: "hello" });
    socket.says({ type: "TurnInfo", event: "EndOfTurn", transcript: "hello there" });
    socket.says("not json");

    expect(events).toEqual([
      { type: "StartOfTurn" },
      { type: "Update", transcript: "hello" },
      { type: "EndOfTurn", transcript: "hello there" },
    ]);
  });

  it("sends ForceEndTurn and a live Configure for a new threshold", () => {
    const { flux, sockets } = setUp();
    flux.sendAudio(frame());
    sockets[0]!.opens();

    flux.forceEndTurn();
    flux.configure({ eotThreshold: 0.8, keyterms: [] });

    expect(json(sockets[0]!.sent)).toEqual([
      { type: "ForceEndTurn" },
      { type: "Configure", thresholds: { eot_threshold: 0.8 } },
    ]);
    expect(sockets[0]!.closed).toBe(false);
  });

  it("opens a new socket with new keyterms in its URL on the next frame", () => {
    const { flux, sockets } = setUp();
    flux.sendAudio(frame());
    sockets[0]!.opens();

    flux.configure({ eotThreshold: 0.7, keyterms: ["LED"] });
    flux.sendAudio(frame());

    expect(sockets[0]!.closed).toBe(true);
    expect(new URL(sockets[1]!.url).searchParams.getAll("keyterm")).toEqual(["LED"]);
  });

  it("opens again after Flux closes the socket, and uses a newly entered key", () => {
    const { flux, sockets, state } = setUp();
    flux.sendAudio(frame());
    sockets[0]!.opens();

    sockets[0]!.close();
    flux.sendAudio(frame());
    state.key = "new-key";
    flux.keyChanged();
    flux.sendAudio(frame());

    expect(sockets.map((s) => s.protocols[1])).toEqual(["dg-key", "dg-key", "new-key"]);
  });

  it("ends the turn under way with the words heard so far when Flux closes the socket mid-turn", () => {
    const { flux, sockets, events } = setUp();
    flux.sendAudio(frame());
    sockets[0]!.opens();
    sockets[0]!.says({ type: "TurnInfo", event: "StartOfTurn", transcript: "" });
    sockets[0]!.says({ type: "TurnInfo", event: "Update", transcript: "add a shopping" });

    sockets[0]!.close();

    expect(events.at(-1)).toEqual({ type: "EndOfTurn", transcript: "add a shopping" });
    sockets[0]!.close();
    expect(events.filter((e) => e.type === "EndOfTurn")).toHaveLength(1);
  });

  it("ends the turn under way when new keyterms close the socket mid-turn, and none between turns", () => {
    const { flux, sockets, events } = setUp();
    flux.sendAudio(frame());
    sockets[0]!.opens();
    sockets[0]!.says({ type: "TurnInfo", event: "StartOfTurn", transcript: "" });
    sockets[0]!.says({ type: "TurnInfo", event: "Update", transcript: "use SQLite" });

    flux.configure({ eotThreshold: 0.7, keyterms: ["Riffbook"] });
    expect(events.at(-1)).toEqual({ type: "EndOfTurn", transcript: "use SQLite" });

    flux.sendAudio(frame());
    sockets[1]!.opens();
    flux.configure({ eotThreshold: 0.7, keyterms: ["Riffbook", "PWHL"] });
    expect(events.filter((e) => e.type === "EndOfTurn")).toHaveLength(1);
  });

  it("waits 5 s before trying again after a socket closes without opening, such as on a wrong key", () => {
    const { flux, sockets, state } = setUp();
    flux.sendAudio(frame());
    sockets[0]!.close();

    state.now = 4_999;
    flux.sendAudio(frame());
    expect(sockets).toHaveLength(1);

    state.now = 5_000;
    flux.sendAudio(frame());
    expect(sockets).toHaveLength(2);
  });

  it("tries a newly entered key at once, without waiting out a failed open", () => {
    const { flux, sockets, state } = setUp();
    flux.sendAudio(frame());
    sockets[0]!.close();

    state.key = "right-key";
    flux.keyChanged();
    flux.sendAudio(frame());

    expect(sockets.map((s) => s.protocols[1])).toEqual(["dg-key", "right-key"]);
  });
});
