// Riffbook's Vite plugin, shipped in the prototype template, driven through the hooks Vite calls.
// Vite itself is not installed here: a stand-in dev server and page stand at its boundary.

import { describe, expect, it, vi } from "vitest";
import riffbook, {
  ERROR_LINE,
  PICK_HTML_LIMIT,
  PICK_LINE,
  PICK_MODE,
  tagJsx,
} from "../prototype-template/riffbook-plugin.js";

/** Runs the client's source as the page does, with Vite's `import.meta.hot` and `window` handed in. */
function runInPage(client: string, page: { hot: unknown; window: unknown }): void {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- the plugin's client is source text the page runs
  const run = new Function("viteHot", "window", client.replaceAll("import.meta.hot", "viteHot")) as (
    hot: unknown,
    window: unknown,
  ) => void;
  run(page.hot, page.window);
}

describe("the prototype's JSX source tags", () => {
  it("tags each HTML element with its file, line and column, and leaves components and fragments alone", () => {
    const code = [
      'import { Card } from "./Card";',
      "export function App() {",
      "  return (",
      '    <main className="app">',
      "      <>",
      "        <Card title={<b>Hi</b>} />",
      "        <p>Don't water <em>today</em></p>",
      "      </>",
      "    </main>",
      "  );",
      "}",
    ].join("\n");

    expect(tagJsx(code, "src/App.tsx").split("\n").slice(3, 7)).toEqual([
      '    <main data-rb-loc="src/App.tsx:4:5" className="app">',
      "      <>",
      '        <Card title={<b data-rb-loc="src/App.tsx:6:22">Hi</b>} />',
      '        <p data-rb-loc="src/App.tsx:7:9">Don\'t water <em data-rb-loc="src/App.tsx:7:24">today</em></p>',
    ]);
  });

  it("is not fooled by comparisons, type arguments, strings, comments or template literals", () => {
    const code = [
      "const [n, setN] = useState<number>(0);",
      "const small = n < 3 && n<4;",
      'const html = "<div>not jsx</div>";',
      "// <span>not jsx</span>",
      "const id = <T,>(x: T) => x;",
      "const label = `${n < 2 ? `<i>` : <u>{n}</u>}`;",
      "const list = items.map((item) => <li key={item}>{item > 1 ? <s>{item}</s> : 'none'}</li>);",
    ].join("\n");

    const tagged = tagJsx(code, "src/List.tsx");

    expect(tagged.match(/<\w+ data-rb-loc="[^"]+"/g)).toEqual([
      '<u data-rb-loc="src/List.tsx:6:34"',
      '<li data-rb-loc="src/List.tsx:7:34"',
      '<s data-rb-loc="src/List.tsx:7:61"',
    ]);
    expect(tagged.split("\n").slice(0, 5)).toEqual(code.split("\n").slice(0, 5));
  });

  it("is not fooled by a quote or a < in a regular expression", () => {
    const code = [
      'const clean = (s: string) => s.replace(/\'/g, "").split(/[/<]/);',
      "const half = n / 2 / 1;",
      'export const A = () => <p>{clean("it\'s")}</p>;',
    ].join("\n");

    expect(tagJsx(code, "src/A.tsx").split("\n")[2]).toBe(
      'export const A = () => <p data-rb-loc="src/A.tsx:3:24">{clean("it\'s")}</p>;',
    );
  });

  it("tags the app's .tsx and .jsx files, named from the prototype's root, and nothing in node_modules", () => {
    const plugin = riffbook({ report: () => {} });
    plugin.configResolved({ root: "/proto", logger: { error: () => {} } });

    expect(plugin.transform("export const A = () => <div />;", "/proto/src/A.tsx?v=1")?.code).toBe(
      'export const A = () => <div data-rb-loc="src/A.tsx:1:24" />;',
    );
    expect(plugin.transform("export const A = () => <div />;", "/proto/src/B.jsx")?.code).toContain(
      'data-rb-loc="src/B.jsx:1:24"',
    );
    expect(plugin.transform("const a = 1;", "/proto/src/a.ts")).toBeNull();
    expect(plugin.transform("<div />", "/proto/node_modules/x/index.jsx")).toBeNull();
    expect(plugin.enforce).toBe("pre");
  });
});

describe("the prototype's errors", () => {
  /** The page as the plugin's client sees it: Vite's HMR client and the window's error events. */
  function standInPage() {
    const hotListeners = new Map<string, (payload: unknown) => void>();
    const windowListeners = new Map<string, (event: unknown) => void>();
    const sent: { event: string; data: unknown }[] = [];
    const hot = {
      on: (event: string, listener: (payload: unknown) => void) => hotListeners.set(event, listener),
      send: (event: string, data: unknown) => sent.push({ event, data }),
    };
    const window = {
      addEventListener: (event: string, listener: (e: unknown) => void) =>
        windowListeners.set(event, listener),
    };
    return { hot, window, sent, hotListeners, windowListeners };
  }

  /** The dev server's side of the HMR channel, with what the plugin printed. */
  function standInServer() {
    const plugin = riffbook({ report: (line) => printed.push(line) });
    const printed: string[] = [];
    const listeners = new Map<string, (data: unknown) => void>();
    plugin.configureServer({ ws: { on: (event, listener) => listeners.set(event, listener) } });
    return { plugin, printed, listeners };
  }

  /** Loads the client the plugin puts in the page, as Vite would, and runs it in a stand-in page. */
  function runClient(plugin: ReturnType<typeof riffbook>) {
    const [script] = plugin.transformIndexHtml();
    const src = script!.attrs.src!;
    expect(src.startsWith("/@id/")).toBe(true);
    const id = plugin.resolveId(src.slice("/@id/".length));
    const client = plugin.load(id!)!;
    const page = standInPage();
    runInPage(client, page);
    return page;
  }

  it("prints each build error Vite logs on stdout for Riffbook, with no page open, once for each file change", () => {
    const { plugin, printed } = standInServer();
    const logged: string[] = [];
    const logger: { error: (msg: string, options?: { error?: unknown }) => void } = {
      error: (msg) => void logged.push(msg),
    };
    plugin.configResolved({ root: "/proto", logger });
    // As Vite 8 logs a module it cannot transform: before the page asks for it, then when it does.
    const err = {
      message: "Transform failed with 1 error:\n[PARSE_ERROR] Unexpected token.",
      plugin: "vite:oxc",
      id: "/proto/src/App.tsx",
      loc: { file: "/proto/src/App.tsx", line: 2, column: 47 },
      frame: "2 |   return <main>>",
    };
    logger.error("Pre-transform error: Transform failed with 1 error", { error: err });
    logger.error("Internal server error: Transform failed with 1 error", { error: err });
    // Something Vite logs with no cause is not a build error.
    logger.error("ws error: closed");
    // The owner fixes it, then breaks it the same way again.
    plugin.watchChange();
    logger.error("Internal server error: Transform failed with 1 error", {
      error: { ...err, loc: undefined },
    });
    plugin.watchChange();
    logger.error("Internal server error: Transform failed with 1 error", {
      error: { ...err, loc: undefined },
    });

    // Vite still logs each itself.
    expect(logged).toHaveLength(5);
    const message = "[vite:oxc] Transform failed with 1 error:\n[PARSE_ERROR] Unexpected token.";
    expect(printed.map((line) => JSON.parse(line.slice(ERROR_LINE.length + 1)) as unknown)).toEqual([
      { kind: "build", message: `${message}\n/proto/src/App.tsx:2:47\n2 |   return <main>>` },
      { kind: "build", message: `${message}\n/proto/src/App.tsx\n2 |   return <main>>` },
      { kind: "build", message: `${message}\n/proto/src/App.tsx\n2 |   return <main>>` },
    ]);
  });

  it("leaves build errors to the dev server: the page sends none, so none is told twice", () => {
    const { plugin } = standInServer();
    const page = runClient(plugin);

    expect(page.hotListeners.has("vite:error")).toBe(false);
  });

  it("sends the page's uncaught errors and unhandled rejections the same way", () => {
    const { plugin, printed, listeners } = standInServer();
    const page = runClient(plugin);

    page.windowListeners.get("error")!({ error: { stack: "TypeError: x is undefined\n    at App" } });
    page.windowListeners.get("unhandledrejection")!({ reason: "no network" });
    for (const { event, data } of page.sent) listeners.get(event)!(data);

    expect(printed).toEqual([
      'riffbook:error {"kind":"runtime","message":"TypeError: x is undefined\\n    at App"}',
      'riffbook:error {"kind":"runtime","message":"Unhandled rejection: no network"}',
    ]);
  });

  it("prints to the dev server's stdout when given nowhere else to report, which is where Riffbook reads it", () => {
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      const listeners = new Map<string, (data: unknown) => void>();
      riffbook().configureServer({ ws: { on: (event, listener) => listeners.set(event, listener) } });

      listeners.get("riffbook:error")!({ kind: "build", message: "bad" });

      expect(write).toHaveBeenCalledWith('riffbook:error {"kind":"build","message":"bad"}\n');
    } finally {
      write.mockRestore();
    }
  });

  it("prints each error on one line, whatever its message holds", () => {
    const { printed, listeners } = standInServer();

    listeners.get("riffbook:error")!({ kind: "runtime", message: "two\nlines" });

    expect(printed).toEqual(['riffbook:error {"kind":"runtime","message":"two\\nlines"}']);
  });
});

describe("the pick overlay", () => {
  /** A stand-in element: what the overlay reads of the DOM's. */
  interface StandInElement {
    tagName: string;
    id: string;
    attrs: Record<string, string>;
    parentElement: StandInElement | null;
    children: StandInElement[];
    outerHTML: string;
    rect: { x: number; y: number; width: number; height: number };
    style: Record<string, string>;
    getAttribute(name: string): string | null;
    setAttribute(name: string, value: string): void;
    closest(selector: string): StandInElement | null;
    getBoundingClientRect(): { x: number; y: number; width: number; height: number };
    appendChild(child: StandInElement): void;
    removeChild(child: StandInElement): void;
  }

  function element(tag: string, attrs: Record<string, string> = {}, children: StandInElement[] = []) {
    const made: StandInElement = {
      tagName: tag.toUpperCase(),
      id: attrs.id ?? "",
      attrs,
      parentElement: null,
      children,
      outerHTML: `<${tag}>…</${tag}>`,
      rect: { x: 10.4, y: 20, width: 120, height: 31.6 },
      style: {},
      getAttribute: (name) => made.attrs[name] ?? null,
      setAttribute: (name, value) => (made.attrs[name] = value),
      // Only the overlay's one selector: the nearest element, itself first, with a `data-rb-loc`.
      closest: (selector) => {
        expect(selector).toBe("[data-rb-loc]");
        for (let e: StandInElement | null = made; e; e = e.parentElement)
          if (e.attrs["data-rb-loc"] !== undefined) return e;
        return null;
      },
      getBoundingClientRect: () => made.rect,
      appendChild: (child) => {
        child.parentElement = made;
        made.children.push(child);
      },
      removeChild: (child) => {
        child.parentElement = null;
        made.children.splice(made.children.indexOf(child), 1);
      },
    };
    for (const child of children) child.parentElement = made;
    return made;
  }

  /** A page whose body holds `<main class="app plants big" data-rb-loc>` with two buttons in it. */
  function standInPage() {
    const label = element("span");
    const water = element("button", { class: "water", "data-rb-loc": "src/App.tsx:12:7" }, [label]);
    water.outerHTML = '<button class="water" data-rb-loc="src/App.tsx:12:7"><span>Water</span></button>';
    const skip = element("button", { class: "water" });
    const main = element("main", { class: "app plants big", "data-rb-loc": "src/App.tsx:10:5" }, [
      water,
      skip,
    ]);
    const body = element("body", {}, [main]);
    const html = element("html", {}, [body]);
    const document = {
      body,
      documentElement: html,
      createElement: (tag: string) => element(tag),
    };
    const listeners = new Map<string, (event: unknown) => void>();
    const window = {
      document,
      // As the browser's for "md:flex": each character a selector reads as syntax, escaped.
      CSS: { escape: (name: string) => name.replace(/[:/.]/g, (c) => "\\" + c) },
      addEventListener: (event: string, listener: (e: unknown) => void) => listeners.set(event, listener),
    };
    const sent: { event: string; data: unknown }[] = [];
    const hot = { on: () => {}, send: (event: string, data: unknown) => sent.push({ event, data }) };
    return { window, hot, sent, listeners, water, label, skip, main, body, html };
  }

  /** Runs the plugin's client in a stand-in page, as the errors tests do. */
  function runOverlay() {
    const printed: string[] = [];
    const plugin = riffbook({ report: (line) => printed.push(line) });
    const server = new Map<string, (data: unknown) => void>();
    plugin.configureServer({ ws: { on: (event, listener) => server.set(event, listener) } });
    const client = plugin.load(plugin.resolveId(plugin.transformIndexHtml()[0]!.attrs.src!.slice(5))!)!;
    const page = standInPage();
    runInPage(client, page);
    /** Riffbook turns pick mode on or off, as the main process does in the Web view. */
    const pickMode = (on: boolean) =>
      page.listeners.get("message")!({ source: page.window, data: { type: PICK_MODE, on } });
    /** The owner clicks `target`: whether the page's own click handlers would still get it. */
    const click = (target: StandInElement) => {
      let acted = true;
      page.listeners.get("click")!({
        target,
        preventDefault: () => (acted = false),
        stopPropagation: () => {},
      });
      return acted;
    };
    /** What the dev server prints of what the page sent it. */
    const deliver = () => {
      for (const { event, data } of page.sent.splice(0)) server.get(event)!(data);
      return printed;
    };
    return { page, pickMode, click, deliver };
  }

  it("does nothing to clicks until Riffbook turns pick mode on", () => {
    const { page, click, deliver } = runOverlay();

    expect(click(page.water)).toBe(true);
    expect(deliver()).toEqual([]);
  });

  it("picks the nearest tagged element in pick mode, instead of clicking it, and the dev server prints it on one line", () => {
    const { page, pickMode, click, deliver } = runOverlay();
    pickMode(true);
    expect(page.html.style.cursor).toBe("crosshair");

    expect(click(page.label)).toBe(false);

    const printed = deliver();
    expect(printed).toHaveLength(1);
    expect(printed[0]!.startsWith(PICK_LINE + " {")).toBe(true);
    expect(JSON.parse(printed[0]!.slice(PICK_LINE.length + 1))).toEqual({
      loc: "src/App.tsx:12:7",
      selector: "main.app.plants > button.water:nth-of-type(1)",
      html: '<button class="water" data-rb-loc="src/App.tsx:12:7"><span>Water</span></button>',
      bounds: { x: 10, y: 20, width: 120, height: 32 },
    });
  });

  it("keeps pick mode until Riffbook ends it, so the page never stops picking while Riffbook shows it on", () => {
    const { page, pickMode, click, deliver } = runOverlay();
    pickMode(true);
    click(page.water);

    expect(click(page.water)).toBe(false);
    expect(page.html.style.cursor).toBe("crosshair");
    expect(deliver()).toHaveLength(2);

    pickMode(false);
    expect(click(page.water)).toBe(true);
    expect(page.html.style.cursor).toBe("");
  });

  it("names an untagged element by its selector alone, and trims long HTML", () => {
    const { page, pickMode, click, deliver } = runOverlay();
    page.skip.outerHTML = "<button>" + "x".repeat(5_000) + "</button>";
    delete page.main.attrs["data-rb-loc"];
    pickMode(true);

    click(page.skip);

    const pick = JSON.parse(deliver()[0]!.slice(PICK_LINE.length + 1)) as {
      loc: unknown;
      selector: string;
      html: string;
    };
    expect(pick.loc).toBeNull();
    expect(pick.selector).toBe("main.app.plants > button.water:nth-of-type(2)");
    expect(pick.html).toHaveLength(PICK_HTML_LIMIT + 1);
  });

  it("outlines the element under the pointer in pick mode, and hides the outline when it ends", () => {
    const { page, pickMode, click } = runOverlay();
    page.listeners.get("mouseover")!({ target: page.water });
    expect(page.body.children).toHaveLength(1);

    pickMode(true);
    page.listeners.get("mouseover")!({ target: page.label });
    const box = page.body.children[1]!;
    expect(box.style).toMatchObject({
      position: "fixed",
      pointerEvents: "none",
      display: "block",
      left: "10.4px",
      top: "20px",
      width: "120px",
      height: "31.6px",
    });

    pickMode(false);
    expect(box.style.display).toBe("none");
    expect(click(page.water)).toBe(true);
  });

  it("escapes ids and classes, such as Tailwind's, so the selector is a valid one", () => {
    const { page, pickMode, click, deliver } = runOverlay();
    page.main.attrs.class = "md:flex w-1/2";
    delete page.main.attrs["data-rb-loc"];
    page.water.id = "go.now";
    pickMode(true);

    click(page.skip);
    click(page.water);

    const [skip, water] = deliver().map(
      (line) => JSON.parse(line.slice(PICK_LINE.length + 1)) as { selector: string },
    );
    expect(skip!.selector).toBe("main.md\\:flex.w-1\\/2 > button.water:nth-of-type(2)");
    expect(water!.selector).toBe("button#go\\.now");
  });

  it("keeps its outline out of the HTML of a picked element that holds it", () => {
    const { page, pickMode, click, deliver } = runOverlay();
    Object.defineProperty(page.body, "outerHTML", {
      get: () => `<body>${page.body.children.map((c) => `<${c.tagName.toLowerCase()}>`).join("")}</body>`,
    });
    pickMode(true);
    page.listeners.get("mouseover")!({ target: page.body });

    click(page.body);

    expect((JSON.parse(deliver()[0]!.slice(PICK_LINE.length + 1)) as { html: string }).html).toBe(
      "<body><main></body>",
    );
    expect(page.body.children).toHaveLength(2);
  });

  it("swallows presses in pick mode, so a page's own mousedown or drag never acts", () => {
    const { page, pickMode } = runOverlay();
    /** Whether the page's own handlers would still get a press. */
    const press = (type: string) => {
      let acted = true;
      page.listeners.get(type)!({
        target: page.water,
        preventDefault: () => (acted = false),
        stopPropagation: () => {},
      });
      return acted;
    };
    expect(press("mousedown")).toBe(true);

    pickMode(true);

    expect(["pointerdown", "mousedown", "pointerup", "mouseup"].map(press)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });

  it("takes pick mode only from a message the page's own window posts", () => {
    const { page, click } = runOverlay();
    page.listeners.get("message")!({ source: {}, data: { type: PICK_MODE, on: true } });

    expect(click(page.water)).toBe(true);
  });
});
