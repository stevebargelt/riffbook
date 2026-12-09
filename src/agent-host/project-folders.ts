// A folder on disk as a Project.

import { statSync } from "node:fs";
import * as path from "node:path";
import type { ProjectRef } from "../engine/adapters";

/** The folder at `folder` as a Project named for it, or undefined when it is not a folder. */
export function inspectFolder(folder: string): ProjectRef | undefined {
  return path.isAbsolute(folder) && isFolder(folder)
    ? { name: path.basename(folder), path: path.resolve(folder) }
    : undefined;
}

function isFolder(file: string): boolean {
  return statSync(file, { throwIfNoEntry: false })?.isDirectory() ?? false;
}
