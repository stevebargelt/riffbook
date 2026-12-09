// The Web view: the running prototype, shown in the Session window in a WebContentsView of its
// own. The prototype is code a Job wrote, so it runs as an untrusted page: its own in-memory
// partition, a sandboxed renderer with no Node and no preload, no new windows, and no navigation
// away from its dev server's origin. Shown again at the same URL, it is not reloaded, so the
// prototype keeps its state while Vite swaps in each edit. Pick mode reaches the page's pick
// overlay (Riffbook's Vite plugin injects it) as a window message, sent again after each load.

import type { Rectangle, WebContentsViewConstructorOptions } from "electron";
import { PICK_MODE } from "../prototype-template/riffbook-plugin.js";

/** The prototypes' session: in memory only, shared with nothing of Riffbook's. */
export const PROTOTYPE_PARTITION = "riffbook-prototype";

/** The Web view's page: sandboxed, isolated, no Node, no preload, in the prototypes' partition. */
export function webViewOptions(): WebContentsViewConstructorOptions {
  return {
    webPreferences: {
      partition: PROTOTYPE_PARTITION,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  };
}

/** What the Web view uses of Electron's WebContentsView. */
export interface ViewLike {
  setBounds(bounds: Rectangle): void;
  setVisible(visible: boolean): void;
  webContents: {
    loadURL(url: string): Promise<void>;
    setWindowOpenHandler(handler: (details: { url: string }) => { action: "deny" }): void;
    on(
      event: "will-navigate" | "will-redirect",
      listener: (event: { url: string; preventDefault(): void }) => void,
    ): void;
    on(event: "did-finish-load", listener: () => void): void;
    executeJavaScript(code: string): Promise<unknown>;
    close(): void;
    capturePage(): Promise<{ toPNG(): Buffer; isEmpty(): boolean }>;
  };
}

/** What the Web view uses of the Session window it sits in. */
export interface WindowLike {
  contentView: { addChildView(view: never): void; removeChildView(view: never): void };
}

export interface WebView {
  /**
   * Shows the prototype at `url` over `bounds` of the window, loading it only if it is not already
   * shown, with its pick overlay on while `picking`.
   */
  show(url: string, bounds: Rectangle, picking: boolean): void;
  /** Hides the Web view, keeping its page as it is. */
  hide(): void;
  /**
   * A screenshot of the page, a base64 PNG, if the Web view is showing `url` now; undefined when
   * it is not. Rejects when the page has drawn nothing yet.
   */
  capture(url: string): Promise<string> | undefined;
  /** Closes the page if it shows `url`: that prototype stopped. */
  drop(url: string): void;
  /**
   * Closes the page, whatever it shows: its window closed. Electron does not close a child
   * view's page with its window, so without this the prototype would run on, unseen.
   */
  close(): void;
}

/** The Web view of one Session window; `makeView` makes the page, with `webViewOptions()`. */
export function webView(window: WindowLike, makeView: () => ViewLike): WebView {
  let shown: { view: ViewLike; url: string; picking: boolean } | undefined;
  let visible = false;

  /** Tells the page's pick overlay whether pick mode is on. */
  function sendPicking(view: ViewLike, on: boolean): void {
    const message = JSON.stringify({ type: PICK_MODE, on });
    void view.webContents.executeJavaScript(`window.postMessage(${message}, "*")`).catch(() => {
      // A page still loading: it is told again when it has.
    });
  }

  function close(): void {
    if (!shown) return;
    window.contentView.removeChildView(shown.view as never);
    shown.view.webContents.close();
    shown = undefined;
  }

  function open(url: string): ViewLike {
    const view = makeView();
    const { origin } = new URL(url);
    const stayHome = (event: { url: string; preventDefault(): void }) => {
      if (originOf(event.url) !== origin) event.preventDefault();
    };
    view.webContents.on("will-navigate", stayHome);
    view.webContents.on("will-redirect", stayHome);
    view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    // A load starts the overlay afresh, off: pick mode is sent again if it is on.
    view.webContents.on("did-finish-load", () => {
      if (shown?.view === view && shown.picking) sendPicking(view, true);
    });
    window.contentView.addChildView(view as never);
    void view.webContents.loadURL(url).catch(() => {
      // A dev server that stopped answering: the next show loads it again.
      if (shown?.view === view) shown.url = "";
    });
    return view;
  }

  return {
    show(url, bounds, picking) {
      if (shown && shown.url !== url) close();
      if (shown) {
        shown.view.setVisible(true);
      } else {
        shown = { view: open(url), url, picking: false };
      }
      shown.view.setBounds(roundBounds(bounds));
      if (shown.picking !== picking) {
        shown.picking = picking;
        sendPicking(shown.view, picking);
      }
      visible = true;
    },
    hide() {
      shown?.view.setVisible(false);
      visible = false;
    },
    capture(url) {
      if (!shown || shown.url !== url || !visible) return undefined;
      return shown.view.webContents.capturePage().then((image) => {
        if (image.isEmpty()) throw new Error("the prototype's page has drawn nothing yet");
        return image.toPNG().toString("base64");
      });
    },
    drop(url) {
      if (shown?.url === url) close();
    },
    close,
  };
}

function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

function roundBounds({ x, y, width, height }: Rectangle): Rectangle {
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.max(0, Math.round(width)),
    height: Math.max(0, Math.round(height)),
  };
}
