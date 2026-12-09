// Riffbook's Vite plugin, shipped in the prototype template, driven through the hooks Vite calls.
// Vite itself is not installed here: a stand-in dev server and page stand at its boundary.

import { describe, expect, it, vi } from "vitest";
import riffbook, { ERROR_LINE, tagJsx } from "../prototype-template/riffbook-plugin.js";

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
    plugin.configResolved({ root: "/proto" });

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
    new Function("viteHot", "window", client.replaceAll("import.meta.hot", "viteHot"))(page.hot, page.window);
    return page;
  }

  it("sends a build error from the page to the dev server, which prints it on stdout for Riffbook", () => {
    const { plugin, printed, listeners } = standInServer();
    const page = runClient(plugin);

    page.hotListeners.get("vite:error")!({
      err: {
        message: "Unexpected token",
        plugin: "vite:react-babel",
        loc: { file: "/proto/src/App.tsx", line: 3, column: 9 },
        frame: "3 |   <main>>",
      },
    });
    for (const { event, data } of page.sent) listeners.get(event)!(data);

    expect(
      printed.map((line) => [
        line.slice(0, ERROR_LINE.length + 1),
        JSON.parse(line.slice(ERROR_LINE.length + 1)),
      ]),
    ).toEqual([
      [
        "riffbook:error ",
        {
          kind: "build",
          message: "[vite:react-babel] Unexpected token\n/proto/src/App.tsx:3:9\n3 |   <main>>",
        },
      ],
    ]);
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
