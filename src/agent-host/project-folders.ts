// Where Projects are found on disk: the git repos directly under `~/code`, and any folder.

import { statSync, readdirSync } from "node:fs";
import * as path from "node:path";
import type { ProjectRef } from "../engine/adapters";

/** The git repos (folders holding `.git`) directly under `codeDir`, or none if it is missing. */
export function scanRepos(codeDir: string): ProjectRef[] {
  let names: string[];
  try {
    names = readdirSync(codeDir);
  } catch {
    return [];
  }
  return names
    .filter((name) => !name.startsWith("."))
    .map((name) => path.join(codeDir, name))
    .filter((dir) => isFolder(dir) && exists(path.join(dir, ".git")))
    .map(asProject);
}

/** The folder at `folder` as a Project named for it, or undefined when it is not a folder. */
export function inspectFolder(folder: string): ProjectRef | undefined {
  return path.isAbsolute(folder) && isFolder(folder) ? asProject(path.resolve(folder)) : undefined;
}

function asProject(folder: string): ProjectRef {
  return { name: path.basename(folder), path: folder };
}

function isFolder(file: string): boolean {
  return statSync(file, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

function exists(file: string): boolean {
  return statSync(file, { throwIfNoEntry: false }) !== undefined;
}
