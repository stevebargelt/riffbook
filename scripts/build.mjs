// Bundles Riffbook's three processes (and the preload) into dist/, the layout
// src/main/main.ts expects: main.js, preload.js, agent-host.js and renderer/, with the
// prototype template beside them in prototype-template/.

import { build as esbuild } from "esbuild";
import { copyFile, cp, mkdir, rm } from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export async function build(outdir = path.join(root, "dist")) {
  await rm(outdir, { recursive: true, force: true });
  // The Agent SDK stays out of the bundle: it is loaded from node_modules with the
  // `claude` binary it ships beside it.
  const node = {
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["electron", "@anthropic-ai/claude-agent-sdk"],
  };

  await Promise.all([
    esbuild({
      ...node,
      entryPoints: [path.join(root, "src/main/main.ts")],
      outfile: path.join(outdir, "main.js"),
    }),
    esbuild({
      ...node,
      entryPoints: [path.join(root, "src/agent-host/main.ts")],
      outfile: path.join(outdir, "agent-host.js"),
    }),
    esbuild({
      ...node,
      entryPoints: [path.join(root, "src/preload/preload.ts")],
      outfile: path.join(outdir, "preload.js"),
    }),
    esbuild({
      bundle: true,
      platform: "browser",
      format: "iife",
      target: "chrome130",
      entryPoints: [path.join(root, "src/renderer/renderer.ts")],
      outfile: path.join(outdir, "renderer/renderer.js"),
    }),
  ]);

  await mkdir(path.join(outdir, "renderer"), { recursive: true });
  for (const file of ["index.html", "styles.css", "mic-worklet.js"]) {
    await copyFile(path.join(root, "src/renderer", file), path.join(outdir, "renderer", file));
  }
  // Riffbook's prototype template, which the agent host copies into each Session's worktree.
  await cp(path.join(root, "src/prototype-template"), path.join(outdir, "prototype-template"), {
    recursive: true,
  });
  return outdir;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await build();
}
