// Home's `AGENTS.md`, the list of the owner's apps: each Project is one of its pointer lines.
// "New project…" and "Adopt repo…" add a line; the Project picker reads them.

import { appendFileSync, readFileSync } from "node:fs";
import * as path from "node:path";
import type { ProjectRef } from "../engine/adapters";
import { inspectFolder } from "./project-folders";

/** Home's `AGENTS.md`. */
export const homeAgents = (homeDir: string) => path.join(homeDir, "AGENTS.md");

/** `file` as the owner writes it: `~/…` when it is under `homeDir`. */
export function shownPath(homeDir: string, file: string): string {
  const relative = path.relative(homeDir, file);
  return relative === "" || relative.startsWith("..") || path.isAbsolute(relative) ? file : `~/${relative}`;
}

/** The pointer line for the app `name` cloned at `folder`: ``- <name>: `<folder>`, <url>``. */
export function pointerLine(homeDir: string, name: string, folder: string, url: string | undefined): string {
  return `- ${name}: \`${shownPath(homeDir, folder)}\`${url ? `, ${url}` : ""}`;
}

/**
 * A list pointer line (``- <name>: `<folder>` …``, as "New project…" writes) or a table row
 * (``| <name> | `<folder>` |``, as the Kit's create-home writes).
 */
const POINTER = /^\s*[-*]\s+([^:`|]+?):\s+`([^`]+)`/;
const TABLE_ROW = /^\s*\|\s*([^|`]+?)\s*\|\s*`([^`]+)`\s*\|/;

/**
 * The apps in `homeDir`'s `AGENTS.md`, in its order: each pointer line whose folder (absolute,
 * or under `~/`) exists, named as the line names it. None when there is no `AGENTS.md`.
 */
export function homeApps(homeDir: string): ProjectRef[] {
  let text: string;
  try {
    text = readFileSync(homeAgents(homeDir), "utf8");
  } catch {
    return [];
  }
  return text.split(/\r?\n/).flatMap((line) => {
    const [, name, where] = line.match(POINTER) ?? line.match(TABLE_ROW) ?? [];
    if (!name || !where) return [];
    const folder = where.startsWith("~/") ? path.join(homeDir, where.slice(2)) : where;
    const project = inspectFolder(folder);
    return project ? [{ name: name.trim(), path: project.path }] : [];
  });
}

/** Appends `line` to home's `AGENTS.md` (made if missing), on a line of its own, unless it has it already. */
export function addPointerLine(homeDir: string, line: string): void {
  const file = homeAgents(homeDir);
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    // No AGENTS.md yet: it is made.
  }
  if (text.split(/\r?\n/).includes(line)) return;
  appendFileSync(file, `${text === "" || text.endsWith("\n") ? "" : "\n"}${line}\n`);
}
