// Riffbook's Vite plugin, shipped in every prototype Riffbook makes. Riffbook owns this file:
// a prototype's Job writes the app around it and leaves it as it is.
//
// - It tags each HTML element in the app's JSX with where it is written, as
//   `data-rb-loc="src/App.tsx:12:7"` (file, line, column), so a point at the page names its source.
// - It prints each build and runtime error as one line on the dev server's stdout,
//   `riffbook:error {"kind":"build"|"runtime","message":"…"}`, for Riffbook to hand to the
//   prototype's Job. A build error is one Vite logs with its cause (a module it cannot transform,
//   on a page's request or a hot update), so it is reported whether or not a page is open; a
//   runtime error is the page's, sent over the HMR channel.
// - It injects the pick overlay. Riffbook turns pick mode on and off with a window message,
//   `{ type: "riffbook:pick-mode", on }`. In pick mode the element under the pointer is outlined,
//   and a click picks it instead of acting: the nearest element with a `data-rb-loc` tag (or the
//   one clicked, untagged), sent over the HMR channel to the dev server, which prints it as one
//   line, `riffbook:pick {"loc":…,"selector":…,"html":…,"bounds":{…}}`, for Riffbook to attach
//   to the owner's next turn. Only Riffbook ends pick mode, once it takes the pick, so the page
//   never stops picking while Riffbook still shows "Picking…" (say, for a pick it did not take).

import * as path from "node:path";

/** What the dev server prints before each error's JSON on stdout. */
export const ERROR_LINE = "riffbook:error";

/** The HMR event the page sends each error on. */
const ERROR_EVENT = "riffbook:error";

/** What the dev server prints before each pick's JSON on stdout. */
export const PICK_LINE = "riffbook:pick";

/** The HMR event the page sends each pick on. */
const PICK_EVENT = "riffbook:pick";

/** The window message that turns pick mode on or off: `{ type: PICK_MODE, on }`. */
export const PICK_MODE = "riffbook:pick-mode";

/** The most of a picked element's HTML sent: enough to see it, never a whole page. */
export const PICK_HTML_LIMIT = 2000;

const CLIENT_ID = "virtual:riffbook-client";
const RESOLVED_CLIENT_ID = "\0" + CLIENT_ID;

// Runs in the prototype's page: sends the page's uncaught errors to the dev server, which reports
// build errors itself.
const CLIENT = `
if (import.meta.hot) {
  const hot = import.meta.hot;
  const send = (kind, message) => hot.send(${JSON.stringify(ERROR_EVENT)}, { kind, message: String(message) });
  window.addEventListener("error", (event) => {
    send("runtime", (event.error && event.error.stack) || event.message);
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    send("runtime", "Unhandled rejection: " + ((reason && reason.stack) || reason));
  });

  // The pick overlay.
  let picking = false;
  let box = null;
  const picked = (node) => {
    if (!node || typeof node.closest !== "function") return null;
    return node.closest("[data-rb-loc]") || node;
  };
  // An id or class such as Tailwind's "md:flex" or "w-1/2" is escaped, so the selector stays valid.
  const escape = (name) => (window.CSS && typeof window.CSS.escape === "function" ? window.CSS.escape(name) : name);
  const selectorOf = (element) => {
    const doc = window.document;
    const parts = [];
    for (let e = element; e && e.tagName && e !== doc.body && e !== doc.documentElement; e = e.parentElement) {
      let part = e.tagName.toLowerCase();
      if (e.id) {
        parts.unshift(part + "#" + escape(e.id));
        break;
      }
      const classes = String(e.getAttribute("class") || "").trim().split(/\\s+/).filter(Boolean).slice(0, 2);
      if (classes.length) part += "." + classes.map(escape).join(".");
      const parent = e.parentElement;
      if (parent) {
        const same = Array.from(parent.children).filter((c) => c.tagName === e.tagName);
        if (same.length > 1) part += ":nth-of-type(" + (same.indexOf(e) + 1) + ")";
      }
      parts.unshift(part);
    }
    return parts.join(" > ");
  };
  const outline = (element) => {
    if (!box) {
      box = window.document.createElement("div");
      box.setAttribute("data-riffbook-overlay", "");
      Object.assign(box.style, {
        position: "fixed",
        pointerEvents: "none",
        zIndex: "2147483647",
        outline: "2px solid #2f6feb",
        background: "rgba(47, 111, 235, 0.12)",
      });
      window.document.body.appendChild(box);
    }
    const r = element ? element.getBoundingClientRect() : null;
    Object.assign(box.style, r
      ? { display: "block", left: r.x + "px", top: r.y + "px", width: r.width + "px", height: r.height + "px" }
      : { display: "none" });
  };
  const setPicking = (on) => {
    picking = on;
    window.document.documentElement.style.cursor = on ? "crosshair" : "";
    if (!on && box) box.style.display = "none";
  };
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (event.source === window && data && data.type === ${JSON.stringify(PICK_MODE)}) setPicking(data.on === true);
  });
  window.addEventListener("mouseover", (event) => {
    if (picking) outline(picked(event.target));
  }, true);
  // In pick mode the press itself is the overlay's too, so a page's onMouseDown or drag never acts.
  for (const press of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
    window.addEventListener(press, (event) => {
      if (!picking) return;
      event.preventDefault();
      event.stopPropagation();
    }, true);
  }
  window.addEventListener("click", (event) => {
    if (!picking) return;
    const element = picked(event.target);
    if (!element) return;
    event.preventDefault();
    event.stopPropagation();
    // The outline is the overlay's, not the page's: out of the HTML of an element that holds it.
    const holder = box && box.parentElement;
    if (holder) holder.removeChild(box);
    const html = String(element.outerHTML);
    if (holder) holder.appendChild(box);
    const r = element.getBoundingClientRect();
    hot.send(${JSON.stringify(PICK_EVENT)}, {
      loc: element.getAttribute("data-rb-loc"),
      selector: selectorOf(element),
      html: html.length > ${PICK_HTML_LIMIT} ? html.slice(0, ${PICK_HTML_LIMIT}) + "…" : html,
      bounds: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) },
    });
  }, true);
}
`;

/**
 * The plugin. `report` gets each error line; it prints to stdout unless given, which is where
 * Riffbook reads it.
 */
export default function riffbook({ report = (line) => process.stdout.write(line + "\n") } = {}) {
  let root = process.cwd();
  // The build error last reported, so one Vite logs twice for one change (as it pre-transforms the
  // module, then on the page's request) is reported once; a file change clears it.
  let lastBuild = null;
  const buildError = (err) => {
    const where = err.loc ? `${err.loc.file || err.id}:${err.loc.line}:${err.loc.column}` : err.id;
    const message = [err.plugin ? `[${err.plugin}] ${err.message}` : err.message, where, err.frame]
      .filter(Boolean)
      .join("\n");
    if (message === lastBuild) return;
    lastBuild = message;
    report(`${ERROR_LINE} ${JSON.stringify({ kind: "build", message })}`);
  };
  return {
    name: "riffbook",
    apply: "serve",
    // Before React's transform, so the tags are still JSX attributes.
    enforce: "pre",
    configResolved(config) {
      root = config.root;
      // Every error Vite logs with its cause is a build error, reported from here: the page may
      // not be open, or may never load far enough to hear of it.
      const logger = config.logger;
      const logError = logger.error;
      logger.error = (msg, options) => {
        logError.call(logger, msg, options);
        if (options && options.error) buildError(options.error);
      };
    },
    watchChange() {
      lastBuild = null;
    },
    transform(code, id) {
      const file = id.split("?")[0];
      if (!/\.[jt]sx$/.test(file) || file.includes("/node_modules/")) return null;
      return { code: tagJsx(code, path.relative(root, file).split(path.sep).join("/")), map: null };
    },
    resolveId(id) {
      return id === CLIENT_ID ? RESOLVED_CLIENT_ID : null;
    },
    load(id) {
      return id === RESOLVED_CLIENT_ID ? CLIENT : null;
    },
    transformIndexHtml() {
      return [{ tag: "script", attrs: { type: "module", src: `/@id/${CLIENT_ID}` }, injectTo: "head" }];
    },
    configureServer(server) {
      server.ws.on(ERROR_EVENT, (data) => {
        const kind = data && data.kind === "build" ? "build" : "runtime";
        const message =
          data && typeof data.message === "string" ? data.message : String(data && data.message);
        report(`${ERROR_LINE} ${JSON.stringify({ kind, message })}`);
      });
      // Riffbook checks each pick it reads; here it is only put on one line.
      server.ws.on(PICK_EVENT, (data) => report(`${PICK_LINE} ${JSON.stringify(data ?? null)}`));
    },
  };
}

// Characters and words after which `<` starts JSX rather than comparing or opening type arguments.
const BEFORE_JSX = new Set(["(", "[", "{", ",", ";", "?", ":", "=", ">", "&", "|", "!"]);
const KEYWORDS_BEFORE_JSX = new Set(["return", "default", "yield", "await", "case", "else", "do"]);

/**
 * `code` with `data-rb-loc="<file>:<line>:<column>"` added to each HTML element (a lowercase
 * tag) in its JSX, at the line and column of its `<`, both counted from 1. Components and
 * fragments are left alone: a component may not pass the attribute on, and TypeScript would
 * refuse it. Strings, comments, template literals, regular expressions and type
 * arguments are not mistaken for JSX; a generic function type (`: <T>(x: T) => T`) is, and the
 * JSX after it up to the next closing tag goes untagged.
 */
export function tagJsx(code, file) {
  const inserts = [];
  const lineStarts = [0];
  for (let k = 0; k < code.length; k++) if (code[k] === "\n") lineStarts.push(k + 1);
  const where = (index) => {
    let line = lineStarts.length - 1;
    while (lineStarts[line] > index) line--;
    return `${line + 1}:${index - lineStarts[line] + 1}`;
  };

  let i = 0;
  const n = code.length;
  const isWord = (c) => c !== undefined && /[\w$]/.test(c);
  const isSpace = (c) => c !== undefined && /\s/.test(c);
  const skipSpace = () => {
    while (isSpace(code[i])) i++;
  };
  const skipQuoted = (quote) => {
    i++;
    while (i < n && code[i] !== quote) i += code[i] === "\\" ? 2 : 1;
    i++;
  };

  // JavaScript (or TypeScript) until the end, or, with `closeBrace`, until the `}` that closes it.
  function js(closeBrace) {
    let depth = 0;
    let before = "(";
    while (i < n) {
      const c = code[i];
      const next = code[i + 1];
      if (isSpace(c)) i++;
      else if (c === "/" && next === "/") while (i < n && code[i] !== "\n") i++;
      else if (c === "/" && next === "*") {
        const end = code.indexOf("*/", i + 2);
        i = end < 0 ? n : end + 2;
      } else if (c === "/" && BEFORE_JSX.has(before)) {
        regex();
        before = "value";
      } else if (c === '"' || c === "'") {
        skipQuoted(c);
        before = "value";
      } else if (c === "`") {
        template();
        before = "value";
      } else if (c === "{") {
        depth++;
        before = "{";
        i++;
      } else if (c === "}") {
        i++;
        if (depth === 0 && closeBrace) return;
        depth--;
        before = "}";
      } else if (c === "<" && BEFORE_JSX.has(before)) {
        const start = i;
        if (element()) before = "value";
        else {
          i = start + 1;
          before = "<";
        }
      } else if (isWord(c)) {
        const start = i;
        while (isWord(code[i])) i++;
        before = KEYWORDS_BEFORE_JSX.has(code.slice(start, i)) ? "(" : "value";
      } else {
        before = c;
        i++;
      }
    }
  }

  // A regular expression literal from its `/`, with its flags: a quote or `<` in it is not code.
  function regex() {
    let inClass = false;
    i++;
    while (i < n && code[i] !== "\n") {
      const c = code[i];
      if (c === "\\") i += 2;
      else {
        i++;
        if (c === "[") inClass = true;
        else if (c === "]") inClass = false;
        else if (c === "/" && !inClass) break;
      }
    }
    while (isWord(code[i])) i++;
  }

  function template() {
    i++;
    while (i < n && code[i] !== "`") {
      if (code[i] === "\\") i += 2;
      else if (code[i] === "$" && code[i + 1] === "{") {
        i += 2;
        js(true);
      } else i++;
    }
    i++;
  }

  // An element or fragment from its `<`; false, having tagged nothing, if this `<` is not JSX.
  function element() {
    const start = i;
    i++;
    skipSpace();
    if (code[i] === ">") {
      i++;
      return children();
    }
    const nameStart = i;
    while (i < n && /[\w$.:-]/.test(code[i])) i++;
    const name = code.slice(nameStart, i);
    if (!/^[A-Za-z_$]/.test(name)) return false;
    const afterName = i;
    skipSpace();
    // `<T,>` and `<T extends …>` are type parameters, not elements.
    if (code[i] === "," || (code.startsWith("extends", i) && !isWord(code[i + 7]))) return false;
    if (/^[a-z][\w-]*$/.test(name)) inserts.push([afterName, ` data-rb-loc="${file}:${where(start)}"`]);
    while (i < n) {
      skipSpace();
      const c = code[i];
      if (c === "/" && code[i + 1] === ">") {
        i += 2;
        return true;
      }
      if (c === ">") {
        i++;
        return children();
      }
      if (c === "{") {
        i++;
        js(true);
      } else if (c === '"' || c === "'") skipQuoted(c);
      else if (c === "<") {
        if (!element()) i++;
      } else i++;
    }
    return true;
  }

  // An element's children, up to and past its closing tag. Text is only text: an apostrophe in it opens no string.
  function children() {
    while (i < n) {
      const c = code[i];
      if (c === "<" && code[i + 1] === "/") {
        const end = code.indexOf(">", i);
        i = end < 0 ? n : end + 1;
        return true;
      }
      if (c === "<") {
        const start = i;
        if (!element()) i = start + 1;
      } else if (c === "{") {
        i++;
        js(true);
      } else i++;
    }
    return true;
  }

  js(false);
  let out = "";
  let from = 0;
  for (const [at, text] of inserts.sort((a, b) => a[0] - b[0])) {
    out += code.slice(from, at) + text;
    from = at;
  }
  return out + code.slice(from);
}
