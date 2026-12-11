// The `## Apps` list in the home repo's `AGENTS.md`: where every Project's pointer line lives.
// "New project…" and "Adopt repo…" add to it; the Project picker reads it.

import { readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import type { ProjectRef } from "../engine/adapters";
import { inspectFolder } from "./project-folders";

/** `file` as the owner writes it: `~/…` when it is under `homeDir`. */
export function shownPath(homeDir: string, file: string): string {
  const relative = path.relative(homeDir, file);
  return relative === "" || relative.startsWith("..") || path.isAbsolute(relative) ? file : `~/${relative}`;
}

/**
 * A list pointer line (`` - <name> (<what it is>): `<folder>` … ``, as "New project…" and "Adopt
 * repo…" write it, the `(<what it is>)` optional and free to hold parentheses of its own) or a
 * table row (``| <name> | `<folder>` |``, as the Kit's create-home writes).
 */
const POINTER = /^\s*[-*]\s+([^:`|(]+?)(?:\s+\(.*?\))?:\s+`([^`]+)`/;
const TABLE_ROW = /^\s*\|\s*([^|`]+?)\s*\|\s*`([^`]+)`\s*\|/;
/** `Dev URL: <url>` anywhere in an app's line, the URL optionally in `<…>`, a final `.` or `,` not its own. */
const DEV_URL = /\bDev URL:\s+<?([^\s<>|`]+?)>?[.,;]?(?=\s|\||$)/i;

/** The dev URL `line` names, normalised; undefined when it names none or one that is not http(s). */
function devUrlOf(line: string): string | undefined {
  const named = line.match(DEV_URL)?.[1];
  if (!named) return undefined;
  try {
    const url = new URL(named);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The apps in home's `AGENTS.md` (`file`), in its order: each pointer line in its `## Apps`
 * section (up to the next heading) whose folder (absolute, or under `~/`, read from `homeDir`)
 * exists, named as the line names it, with the dev URL it names (`Dev URL: <url>`), if any.
 * None when there is no such file or section.
 */
export function listApps(file: string, homeDir: string): ProjectRef[] {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const lines = text.split(/\r?\n/);
  const heading = lines.findIndex((line) => /^##\s+Apps\s*$/.test(line));
  if (heading === -1) return [];
  const next = lines.findIndex((line, i) => i > heading && /^#{1,2}\s/.test(line));
  return lines.slice(heading + 1, next === -1 ? undefined : next).flatMap((line) => {
    const [, name, where] = line.match(POINTER) ?? line.match(TABLE_ROW) ?? [];
    if (!name || !where) return [];
    const folder = where.startsWith("~/") ? path.join(homeDir, where.slice(2)) : where;
    const project = inspectFolder(folder);
    if (!project) return [];
    const devUrl = devUrlOf(line);
    return [{ name: name.trim(), path: project.path, ...(devUrl ? { devUrl } : {}) }];
  });
}

/** A repo, as its pointer line in home's `## Apps` list tells it. */
export interface App {
  name: string;
  /** What it is, in a few words on one line; left out of the line when not known (an adopted repo). */
  whatItIs?: string;
  /** Its clone, as written in the line: `~/code/<name>`. */
  folder: string;
  /** Its GitHub URL, as `gh` prints it: `https://github.com/<owner>/<name>`. */
  url: string;
  visibility: "Public" | "Private";
}

export interface HomeApps {
  /**
   * The pointer line for `app`, in the form home's Apps list asks for:
   * `` - <name> (<what it is>): `~/code/<name>`. Clone from <remote> if missing. Public. ``
   * The remote takes the form of the list's other lines (`git@github.com:<owner>/<name>.git`,
   * say), or is `app.url` when they show none. With no `whatItIs`, the line has no
   * `(<what it is>)`.
   */
  lineFor(app: App): string;
  /**
   * Adds `line` as the last item of the Apps list (before whatever follows the list), unless the
   * list already has a line for that repo. Reads the file again first; throws when it is gone or
   * has no Apps list any more, or cannot be written.
   */
  add(line: string): void;
}

/**
 * Home's Apps list in `file` (`shown` is how messages name it). Throws, naming it, when the file
 * is missing or has no `## Apps` heading: neither is made or restructured here.
 */
export function homeApps(file: string, shown: string): HomeApps {
  const text = read(file, shown);
  const list = appsList(text, shown);
  const examples = list.items.flatMap((item) => item.match(/Clone from (\S+) if missing/)?.[1] ?? []);

  return {
    lineFor(app) {
      return (
        `- ${app.name}${app.whatItIs ? ` (${app.whatItIs})` : ""}: \`${app.folder}\`. ` +
        `Clone from ${remote(app.url, examples)} if missing. ${app.visibility}.`
      );
    },
    add(line) {
      const now = read(file, shown);
      const { lines, end, items } = appsList(now, shown);
      const name = (item: string) => item.match(/^[-*] (\S+?):? /)?.[1];
      if (items.some((item) => name(item) === name(line))) return;
      const eol = now.includes("\r\n") ? "\r" : "";
      const before = lines.slice(0, end);
      // A list that runs to the end of a file with no final newline: end its last line first.
      const atEnd = end === lines.length;
      if (atEnd) before[end - 1] += eol;
      // An empty list starts a blank line under its heading, and ends with one before any
      // paragraph right under it, so that paragraph does not run on into the new item.
      const insert = items.length === 0 ? [eol, line + eol] : [line + eol];
      if (items.length === 0 && !atEnd && lines[end]!.trim() !== "") insert.push(eol);
      writeFileSync(file, [...before, ...insert, ...(atEnd ? [""] : lines.slice(end))].join("\n"));
    },
  };
}

function read(file: string, shown: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new Error(`${shown} is missing`, { cause: error });
    throw error;
  }
}

/**
 * The file's lines (split on `\n`, so each keeps any `\r`), its Apps list's items (each with its
 * continuation lines, joined), and `end`: the index just after the last item, or after the
 * heading when the list is empty.
 */
function appsList(text: string, shown: string) {
  const lines = text.split("\n");
  const plain = (i: number) => lines[i]!.replace(/\r$/, "");
  const heading = lines.findIndex((_, i) => /^##\s+Apps\s*$/.test(plain(i)));
  if (heading === -1) throw new Error(`${shown} has no \`## Apps\` list`);
  const items: string[] = [];
  let end = heading + 1;
  for (let i = heading + 1; i < lines.length; i++) {
    const line = plain(i);
    if (/^[-*] /.test(line)) {
      items.push(line);
      end = i + 1;
    } else if (/^\s+\S/.test(line) && items.length > 0) {
      // An indented line belongs to the item above: its next line, or (after a blank line) a
      // paragraph of its own, which the list carries on past.
      if (end === i) items[items.length - 1] += ` ${line.trim()}`;
      end = i + 1;
    } else if (line.trim() !== "") {
      break;
    }
  }
  return { lines, end, items };
}

/**
 * `url`'s repo, written in the form of the first of `examples` (the other lines' remotes) that
 * names a GitHub repo; else `url` itself.
 */
function remote(url: string, examples: string[]): string {
  const repo = url.match(/github\.com\/([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/)?.[1];
  const form = examples
    .map((example) => example.match(/^(.*github\.com[:/])[^/\s`]+\/[^/\s`]+?((?:\.git)?`?)$/))
    .find(Boolean);
  return repo && form ? `${form[1]}${repo}${form[2]}` : url;
}
