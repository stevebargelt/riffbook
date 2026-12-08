// Riffbook's app data on disk: the added folders, and each Session's record and transcript,
// in a folder per Project under Riffbook's own app-data folder (never inside a Project, so
// nothing here is ever committed). Audio is never written.

import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import type { AppData, SessionRecord } from "../engine/adapters";

/**
 * App data kept under `root` (Electron's userData folder):
 * `added-folders.json`, and `projects/<the Project's path, URI-encoded>/<Session id>.json`.
 */
export function fileAppData(root: string): AppData {
  const foldersFile = path.join(root, "added-folders.json");
  const projectDir = (projectPath: string) => path.join(root, "projects", encodeURIComponent(projectPath));

  return {
    addedFolders() {
      const folders = readJson(foldersFile);
      return Array.isArray(folders) ? folders.filter((f): f is string => typeof f === "string") : [];
    },
    setAddedFolders(paths) {
      writeJson(foldersFile, paths);
    },
    sessions(projectPath) {
      const dir = projectDir(projectPath);
      let files: string[];
      try {
        files = readdirSync(dir).filter((file) => file.endsWith(".json"));
      } catch {
        return [];
      }
      return files
        .map((file) => readJson(path.join(dir, file)) as SessionRecord | undefined)
        .filter((record): record is SessionRecord => record?.projectPath === projectPath);
    },
    saveSession(record) {
      writeJson(path.join(projectDir(record.projectPath), `${encodeURIComponent(record.id)}.json`), record);
    },
  };
}

/** The file's JSON, or undefined when it is missing or unreadable. */
function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

/** Writes beside the file and renames over it, so a crash mid-write never leaves half a record. */
function writeJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const partial = `${file}.partial`;
  writeFileSync(partial, JSON.stringify(value, null, 2));
  renameSync(partial, file);
}
