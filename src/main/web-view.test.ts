import { describe, expect, it } from "vitest";
import { PICK_MODE } from "../prototype-template/riffbook-plugin.js";
import { promised } from "../shared/promised";
import { PROTOTYPE_PARTITION, webView, webViewOptions, type ViewLike } from "./web-view";

/** Stands in for Electron's WebContentsView: records what is done to it. */
function standInView(loads: Promise<void> = Promise.resolve()) {
  /** What the page has drawn: a PNG's bytes, or nothing yet. */
  let drawn = Buffer.from("the page's PNG");
  const listeners = new Map<string, (event: { url: string; preventDefault(): void }) => void>();
  let loaded: (() => void) | undefined;
  let openHandler: ((details: { url: string }) => { action: string }) | undefined;
  const record = {
    loaded: [] as string[],
    bounds: [] as unknown[],
    visible: [] as boolean[],
    closed: false,
    /** The scripts run in the page. */
    ran: [] as string[],
    /** The page finishes loading, as after a reload. */
    finishLoad: () => loaded!(),
    /** Whether the page may go to `url`. */
    navigates(url: string, event: "will-navigate" | "will-redirect" = "will-navigate"): boolean {
      let prevented = false;
      listeners.get(event)!({ url, preventDefault: () => (prevented = true) });
      return !prevented;
    },
    opens: (url: string) => openHandler!({ url }),
    drawNothing: () => (drawn = Buffer.alloc(0)),
  };
  const view: ViewLike = {
    setBounds: (bounds) => record.bounds.push(bounds),
    setVisible: (visible) => record.visible.push(visible),
    webContents: {
      loadURL: (url) => {
        record.loaded.push(url);
        return loads;
      },
      setWindowOpenHandler: (handler) => (openHandler = handler),
      on: (event: string, listener: never) => {
        if (event === "did-finish-load") loaded = listener;
        else listeners.set(event, listener);
      },
      executeJavaScript: (code) => {
        record.ran.push(code);
        return Promise.resolve();
      },
      close: () => (record.closed = true),
      capturePage: () => promised(() => ({ toPNG: () => drawn, isEmpty: () => drawn.length === 0 })),
    },
  };
  return { view, record };
}

function standInWindow(loads: Array<Promise<void>> = []) {
  const views: ReturnType<typeof standInView>[] = [];
  const children: ViewLike[] = [];
  const window = {
    contentView: {
      addChildView: (view: never) => children.push(view),
      removeChildView: (view: never) => children.splice(children.indexOf(view), 1),
    },
  };
  const make = () => {
    const made = standInView(loads.shift());
    views.push(made);
    return made.view;
  };
  return { window, make, views, children };
}

const url = "http://127.0.0.1:5199/";
const bounds = { x: 600.4, y: 40, width: 679.6, height: 760 };

describe("the Web view", () => {
  it("runs the prototype sandboxed, isolated, with no Node and no preload, in a partition of its own", () => {
    const { webPreferences } = webViewOptions();
    expect(webPreferences).toEqual({
      partition: PROTOTYPE_PARTITION,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    });
    expect(PROTOTYPE_PARTITION.startsWith("persist:")).toBe(false);
  });

  it("loads the prototype once over the pane, and keeps its page (and its state) when shown again", () => {
    const { window, make, views, children } = standInWindow();
    const web = webView(window, make);

    web.show(url, bounds, false);
    web.show(url, { ...bounds, width: 500 }, false);
    web.hide();
    web.show(url, bounds, false);

    expect(views).toHaveLength(1);
    const [{ record, view }] = views as [ReturnType<typeof standInView>];
    expect(record.loaded).toEqual([url]);
    expect(children).toEqual([view]);
    expect(record.bounds).toEqual([
      { x: 600, y: 40, width: 680, height: 760 },
      { x: 600, y: 40, width: 500, height: 760 },
      { x: 600, y: 40, width: 680, height: 760 },
    ]);
    expect(record.visible).toEqual([true, false, true]);
  });

  it("lets the prototype navigate only within its dev server, and open no window", () => {
    const { window, make, views } = standInWindow();
    webView(window, make).show(url, bounds, false);
    const { record } = views[0]!;

    expect(record.navigates("http://127.0.0.1:5199/settings")).toBe(true);
    expect(record.navigates("http://127.0.0.1:5200/")).toBe(false);
    expect(record.navigates("https://evil.example/")).toBe(false);
    expect(record.navigates("file:///etc/passwd")).toBe(false);
    expect(record.navigates("https://evil.example/", "will-redirect")).toBe(false);
    expect(record.opens("http://127.0.0.1:5199/popup")).toEqual({ action: "deny" });
  });

  it("closes the page when another prototype is shown, or when its own stops", () => {
    const { window, make, views, children } = standInWindow();
    const web = webView(window, make);
    const other = "http://127.0.0.1:5201/";

    web.show(url, bounds, false);
    web.show(other, bounds, false);
    expect(views.map((v) => [v.record.loaded, v.record.closed])).toEqual([
      [[url], true],
      [[other], false],
    ]);
    expect(children).toEqual([views[1]!.view]);

    web.drop(url);
    expect(views[1]!.record.closed).toBe(false);
    web.drop(other);
    expect(views[1]!.record.closed).toBe(true);
    expect(children).toEqual([]);

    // Shown again after it stopped, it loads afresh.
    web.show(other, bounds, false);
    expect(views).toHaveLength(3);
    expect(views[2]!.record.loaded).toEqual([other]);
  });

  it("closes the page with its window, whichever prototype it shows, and loads afresh if shown again", () => {
    const { window, make, views, children } = standInWindow();
    const web = webView(window, make);

    web.close();
    web.show(url, bounds, false);
    web.hide();
    web.close();
    expect(views.map((v) => v.record.closed)).toEqual([true]);
    expect(children).toEqual([]);

    web.show(url, bounds, false);
    expect(views).toHaveLength(2);
    expect(views[1]!.record.loaded).toEqual([url]);
  });

  it("loads the prototype again when its page failed to load, as when its dev server was not yet answering", async () => {
    const { window, make, views } = standInWindow([Promise.reject(new Error("ERR_CONNECTION_REFUSED"))]);
    const web = webView(window, make);

    web.show(url, bounds, false);
    await Promise.resolve();
    await Promise.resolve();
    web.show(url, bounds, false);

    expect(views.map((v) => [v.record.loaded, v.record.closed])).toEqual([
      [[url], true],
      [[url], false],
    ]);
  });

  it("turns the page's pick overlay on and off with pick mode, and on again after the page reloads", () => {
    const { window, make, views } = standInWindow();
    const web = webView(window, make);
    const message = (on: boolean) => `window.postMessage(${JSON.stringify({ type: PICK_MODE, on })}, "*")`;

    web.show(url, bounds, false);
    const { record } = views[0]!;
    web.show(url, bounds, true);
    web.show(url, { ...bounds, width: 500 }, true);
    expect(record.ran).toEqual([message(true)]);

    record.finishLoad();
    web.show(url, bounds, false);
    expect(record.ran).toEqual([message(true), message(true), message(false)]);

    record.finishLoad();
    expect(record.ran).toHaveLength(3);
  });

  it("takes a screenshot of the prototype it shows, as a base64 PNG", async () => {
    const { window, make } = standInWindow();
    const web = webView(window, make);
    web.show(url, bounds, false);

    expect(await web.capture(url)).toBe(Buffer.from("the page's PNG").toString("base64"));
  });

  it("takes no screenshot of a prototype it does not show, or while hidden", () => {
    const { window, make } = standInWindow();
    const web = webView(window, make);
    expect(web.capture(url)).toBeUndefined();

    web.show(url, bounds, false);
    expect(web.capture("http://127.0.0.1:5200/")).toBeUndefined();

    web.hide();
    expect(web.capture(url)).toBeUndefined();

    web.show(url, bounds, false);
    expect(web.capture(url)).toBeDefined();
  });

  it("says so when the page has drawn nothing yet", async () => {
    const { window, make, views } = standInWindow();
    const web = webView(window, make);
    web.show(url, bounds, false);
    views[0]!.record.drawNothing();

    await expect(web.capture(url)).rejects.toThrow("the prototype's page has drawn nothing yet");
  });
});
