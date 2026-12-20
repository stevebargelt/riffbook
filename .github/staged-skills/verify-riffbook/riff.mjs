#!/usr/bin/env node
// Drive a Riffbook instance for verification: launch it isolated, check it, click, type, read
// and screenshot through the Chrome DevTools Protocol, then tear down only what was started.
// No dependencies: Node 24's fetch and WebSocket. Run from anywhere inside the riffbook checkout.
//
//   riff.mjs launch [--port 9333] [--app Riffbook.app] [--audio said.wav] [--home dir] [--seed dir] [--real-mic]
//                                      build, start Electron with its own userData, wait for the picker;
//                                      --app runs a packaged build (no build), --audio plays a WAV as the mic once,
//                                      --home gives the app another home folder (no ~/.config/riffbook),
//                                      --seed copies a folder into the fresh userData first,
//                                      --real-mic uses the Mac's mic instead of the fake one
//   add --web to click/type/key/wait/text/eval/shot to drive the Web view's page (the prototype)
//   riff.mjs doctor                    is the instance up, ours, on this checkout (or --app), and logged in?
//   riff.mjs click <css> [--text s]    real mouse click at the centre of the first match (containing s)
//   riff.mjs type <css> <text>         click the element, then insert text
//   riff.mjs key <Enter|Escape|Tab|Space> press a key (add --shift for Shift)
//   riff.mjs wait <css> [--text s] [--gone] [--timeout ms]   wait until a match (containing s) shows, or none does
//   riff.mjs text <css> [--text s]     print the first match's innerText
//   riff.mjs eval <js>                 print a JSON-able expression's value (read-only use)
//   riff.mjs shot <name>               PNG of the window into the run's evidence folder
//   riff.mjs stop                      kill the instance this run started, delete its userData
//
// State lives in ~/.cache/riffbook-verify/current.json (the run in use). Evidence goes to
// ~/.cache/riffbook-verify/<run>/evidence/ and survives `stop`.

import { spawn, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, openSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const ROOT = path.join(homedir(), ".cache", "riffbook-verify");
const CURRENT = path.join(ROOT, "current.json");
const [cmd, ...rest] = process.argv.slice(2);
// Flags that take a value, and flags that don't; everything else is a positional argument.
const VALUED = new Set(["port", "text", "timeout", "audio", "home", "app", "seed"]);
const opts = {};
const args = [];
for (let i = 0; i < rest.length; i++) {
  const m = rest[i].match(/^--(.+)$/);
  if (!m) args.push(rest[i]);
  else if (VALUED.has(m[1])) opts[m[1]] = rest[++i];
  else opts[m[1]] = true;
}
const flag = (name, fallback) => opts[name] ?? fallback;
const has = (name) => opts[name] === true;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const die = (msg) => {
  console.error(`riff: ${msg}`);
  process.exit(1);
};

function repoRoot() {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  } catch {
    die("run me inside the riffbook checkout");
  }
}
const state = () =>
  existsSync(CURRENT)
    ? JSON.parse(readFileSync(CURRENT, "utf8"))
    : die("no instance: run `riff.mjs launch` first");
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// Riffbook's own window, or with --web the Web view's page (the running prototype, served over http).
async function pageTarget(port, web = has("web")) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = web
    ? list.find((t) => t.type === "page" && /^https?:/.test(t.url))
    : list.find((t) => t.type === "page" && t.url.endsWith("/renderer/index.html"));
  if (!page) throw new Error(`no ${web ? "Web view page" : "Riffbook window"} among ${list.length} targets`);
  return page;
}

// One CDP session per command: connect, send, close.
async function cdp(port, fn) {
  const page = await pageTarget(port);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error("CDP websocket failed"));
  });
  let seq = 0;
  const waiting = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && waiting.has(m.id)) {
      const { res, rej } = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) rej(new Error(m.error.message));
      else res(m.result);
    }
  };
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const id = ++seq;
      waiting.set(id, { res, rej });
      ws.send(JSON.stringify({ id, method, params }));
    });
  try {
    return await fn(send);
  } finally {
    ws.close();
  }
}

async function evaluate(send, expression) {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails)
    throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}

// The first element matching css (and, with text, whose innerText contains it).
const probe = (css, text) => `(() => {
  const all = [...document.querySelectorAll(${JSON.stringify(css)})];
  const el = ${JSON.stringify(text ?? null)} === null ? all[0] : all.find((e) => (e.innerText ?? "").includes(${JSON.stringify(text ?? "")}));
  if (!el) return null;
  el.scrollIntoView({ block: "center" });
  const r = el.getBoundingClientRect();
  const visible = r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden" && !el.closest("[hidden]");
  return { x: r.x + r.width / 2, y: r.y + r.height / 2, visible, text: el.innerText ?? el.value ?? "", disabled: !!el.disabled };
})()`;

async function click(send, css, text) {
  const p = await evaluate(send, probe(css, text));
  if (!p) die(`click: nothing matches ${css}${text ? ` containing "${text}"` : ""}`);
  if (!p.visible) die(`click: ${css} is not visible`);
  if (p.disabled) die(`click: ${css} is disabled`);
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
    await send("Input.dispatchMouseEvent", { type, x: p.x, y: p.y, button: "left", clickCount: 1 });
}

// name: [windowsVirtualKeyCode, text, DOM key]. Space's DOM key is " ", not its name.
const KEYS = {
  Enter: [13, "\r", "Enter"],
  Escape: [27, "", "Escape"],
  Tab: [9, "", "Tab"],
  Space: [32, " ", " "],
};

async function main() {
  if (cmd === "launch") {
    const repo = repoRoot();
    const port = Number(flag("port", 9333));
    if (existsSync(CURRENT) && alive(-state().pid))
      die("an earlier run is still up: `riff.mjs stop` it first, or it can no longer be stopped");
    try {
      await fetch(`http://127.0.0.1:${port}/json/version`);
      die(`port ${port} already answers: another instance? use --port or riff.mjs stop`);
    } catch {
      // Nothing answers on the port: it is free.
    }
    const run = new Date().toISOString().replace(/[:.]/g, "-");
    const dir = path.join(ROOT, run);
    const data = path.join(dir, "user-data");
    const evidence = path.join(dir, "evidence");
    mkdirSync(data, { recursive: true });
    mkdirSync(evidence, { recursive: true });
    // --seed dir: copied into the fresh userData first, as an earlier Riffbook would have left it.
    if (flag("seed")) cpSync(path.resolve(flag("seed")), data, { recursive: true });
    writeFileSync(path.join(dir, "launched"), run); // a fixed mtime for "written since launch" checks
    const log = openSync(path.join(evidence, "app.log"), "a");
    const app = flag("app") && path.resolve(flag("app"));
    let electron;
    if (app) {
      electron = path.join(app, "Contents", "MacOS", "Riffbook");
      if (!existsSync(electron)) die(`no ${electron}: run \`pnpm package\` first`);
    } else {
      console.log("building…");
      try {
        execFileSync("pnpm", ["build"], { cwd: repo, stdio: ["ignore", log, log] });
      } catch {
        die(`pnpm build failed; see ${path.join(evidence, "app.log")}`);
      }
      electron = path.join(repo, "node_modules", ".bin", "electron");
      if (!existsSync(electron)) die("no node_modules: run `pnpm install` in the checkout");
    }
    const audio = flag("audio") && path.resolve(flag("audio"));
    if (audio && !existsSync(audio)) die(`no ${audio}`);
    const home = flag("home") && path.resolve(flag("home"));
    const child = spawn(
      electron,
      [
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${data}`,
        // A fake mic and no permission prompt: the real mic and Deepgram never hear the room.
        // --real-mic keeps the Mac's own mic, for a person using the instance by voice.
        ...(has("real-mic") ? [] : ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"]),
        // A WAV played once as the mic, so Deepgram hears real speech: `--audio said.wav`.
        // The audio service's own sandbox cannot read the file, so it alone is turned off.
        ...(audio
          ? [`--use-file-for-fake-audio-capture=${audio}%noloop`, "--disable-features=AudioServiceSandbox"]
          : []),
        ...(app ? [] : ["."]),
      ],
      {
        cwd: repo,
        detached: true,
        stdio: ["ignore", log, log],
        env: home ? { ...process.env, HOME: home } : process.env,
      },
    );
    child.unref();
    writeFileSync(
      CURRENT,
      JSON.stringify({ pid: child.pid, port, repo, dir, data, evidence, run, app }, null, 2),
    );
    for (let i = 0; i < 60; i++) {
      await sleep(500);
      if (!alive(child.pid)) die(`Electron exited at start; see ${path.join(evidence, "app.log")}`);
      try {
        const ready = await cdp(port, (send) =>
          evaluate(send, `!!document.querySelector("#projects-screen:not([hidden]) #project-list li")`),
        );
        if (ready) {
          console.log(`ready: pid ${child.pid}, port ${port}\nevidence: ${evidence}`);
          return;
        }
      } catch {
        // Not up yet: try again.
      }
    }
    die("the Project picker never listed a Project within 30 s; run `riff.mjs doctor`");
  }

  if (cmd === "doctor") {
    const s = state();
    const out = [];
    const ok = (good, what) => out.push(`${good ? "ok  " : "FAIL"} ${what}`);
    ok(alive(s.pid), `process ${s.pid} we started is running`);
    let page;
    try {
      page = await pageTarget(s.port);
      ok(true, `CDP on port ${s.port} answers`);
    } catch (e) {
      ok(false, `CDP on port ${s.port}: ${e.message}`);
    }
    if (page) {
      const want = s.app ? `file://${s.app}/` : `file://${s.repo}/dist/`;
      ok(decodeURIComponent(page.url).startsWith(want), `window loads ${want} (not another build)`);
      const screen = await cdp(s.port, (send) =>
        evaluate(
          send,
          `[...document.querySelectorAll("[id$=-screen]")].filter(e => !e.hidden).map(e => e.id).join(",")`,
        ),
      );
      ok(Boolean(screen), `showing: ${screen || "no screen"}`);
    }
    const head = execFileSync("git", ["-C", s.repo, "log", "--oneline", "-1"], { encoding: "utf8" }).trim();
    out.push(`info checkout at ${head}`);
    for (const [bin, argv, what] of [
      ["claude", ["auth", "status"], "Claude login (Jobs need it)"],
      ["gh", ["auth", "status"], "gh login (Spec, Tickets, New project, Adopt need it)"],
    ]) {
      try {
        execFileSync(bin, argv, { stdio: "ignore" });
        ok(true, what);
      } catch {
        // An agent runner's shell is given no Claude credentials (scripts/runner-verify-setup.sh):
        // there the journeys that need Jobs are the owner's, and the rest still run.
        if (bin === "claude" && process.env.GITHUB_ACTIONS === "true")
          out.push(`skip ${what}: none in an agent runner; journeys needing Jobs are the owner's`);
        else ok(false, what);
      }
    }
    console.log(out.join("\n"));
    if (out.some((l) => l.startsWith("FAIL"))) process.exit(1);
    return;
  }

  if (cmd === "stop") {
    if (!existsSync(CURRENT)) return console.log("nothing to stop");
    const s = state();
    // The process group we spawned, never by name, even when Electron itself has already exited:
    // the agent host, dev servers and Jobs it left are still in the group.
    if (alive(-s.pid)) {
      process.kill(-s.pid, "SIGTERM");
      for (let i = 0; i < 20 && alive(-s.pid); i++) await sleep(250);
      if (alive(-s.pid)) process.kill(-s.pid, "SIGKILL");
    }
    rmSync(s.data, { recursive: true, force: true });
    rmSync(CURRENT, { force: true });
    console.log(`stopped ${s.pid}; userData removed; evidence kept at ${s.evidence}`);
    return;
  }

  const s = state();
  await cdp(s.port, async (send) => {
    if (cmd === "click") return click(send, args[0], flag("text"));
    if (cmd === "type") {
      await click(send, args[0]);
      return send("Input.insertText", { text: args[1] ?? "" });
    }
    if (cmd === "key") {
      const [code, text, key] = KEYS[args[0]] ?? die(`key: one of ${Object.keys(KEYS).join(", ")}`);
      const modifiers = has("shift") ? 8 : 0;
      for (const type of ["keyDown", "keyUp"])
        await send("Input.dispatchKeyEvent", {
          type,
          key,
          code: args[0],
          windowsVirtualKeyCode: code,
          text: type === "keyDown" ? text : undefined,
          modifiers,
        });
      return;
    }
    if (cmd === "wait") {
      const want = flag("text"),
        gone = has("gone");
      const deadline = Date.now() + Number(flag("timeout", 15000));
      let last;
      while (Date.now() < deadline) {
        last = await evaluate(send, probe(args[0], want));
        const shown = Boolean(last?.visible);
        if (gone ? !shown : shown) return console.log(gone ? `gone: ${args[0]}` : `shown: ${args[0]}`);
        await sleep(300);
      }
      die(
        `wait: ${args[0]}${want ? ` with "${want}"` : ""} ${gone ? "still shown" : "not shown"}; last text: ${JSON.stringify(last?.text?.slice(0, 300) ?? null)}`,
      );
    }
    if (cmd === "text") {
      const p = await evaluate(send, probe(args[0], flag("text")));
      if (!p) die(`text: nothing matches ${args[0]}`);
      return console.log(p.text);
    }
    if (cmd === "eval") return console.log(JSON.stringify(await evaluate(send, args[0]), null, 1));
    if (cmd === "shot") {
      const name = (args[0] || "shot").replace(/[^\w.-]/g, "_");
      const { data } = await send("Page.captureScreenshot", { format: "png" });
      const file = path.join(s.evidence, `${name}.png`);
      writeFileSync(file, Buffer.from(data, "base64"));
      return console.log(file);
    }
    die(`unknown command ${cmd}; see the header of riff.mjs`);
  });
}

main().catch((e) => die(e.message));
