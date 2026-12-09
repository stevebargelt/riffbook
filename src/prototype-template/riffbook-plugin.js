// Riffbook's Vite plugin, shipped in every prototype Riffbook makes. Riffbook owns this file:
// a prototype's Job writes the app around it and leaves it as it is.
//
// - It tags each HTML element in the app's JSX with where it is written, as
//   `data-rb-loc="src/App.tsx:12:7"` (file, line, column), so a point at the page names its source.
// - It forwards build and runtime errors over the HMR channel to the dev server, which prints each
//   as one line on stdout, `riffbook:error {"kind":"build"|"runtime","message":"…"}`, for Riffbook
//   to hand to the prototype's Job.

import * as path from "node:path";

/** What the dev server prints before each error's JSON on stdout. */
export const ERROR_LINE = "riffbook:error";

/** The HMR event the page sends each error on. */
const ERROR_EVENT = "riffbook:error";

const CLIENT_ID = "virtual:riffbook-client";
const RESOLVED_CLIENT_ID = "\0" + CLIENT_ID;

// Runs in the prototype's page: sends Vite's build errors and the page's uncaught errors to the dev server.
const CLIENT = `
if (import.meta.hot) {
  const hot = import.meta.hot;
  const send = (kind, message) => hot.send(${JSON.stringify(ERROR_EVENT)}, { kind, message: String(message) });
  hot.on("vite:error", (payload) => {
    const err = (payload && payload.err) || {};
    const where = err.loc ? err.loc.file + ":" + err.loc.line + ":" + err.loc.column : err.id;
    send("build", [err.plugin ? "[" + err.plugin + "] " + err.message : err.message, where, err.frame]
      .filter(Boolean)
      .join("\\n"));
  });
  window.addEventListener("error", (event) => {
    send("runtime", (event.error && event.error.stack) || event.message);
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    send("runtime", "Unhandled rejection: " + ((reason && reason.stack) || reason));
  });
}
`;

/**
 * The plugin. `report` gets each error line; it prints to stdout unless given, which is where
 * Riffbook reads it.
 */
export default function riffbook({ report = (line) => process.stdout.write(line + "\n") } = {}) {
  let root = process.cwd();
  return {
    name: "riffbook",
    apply: "serve",
    // Before React's transform, so the tags are still JSX attributes.
    enforce: "pre",
    configResolved(config) {
      root = config.root;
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
