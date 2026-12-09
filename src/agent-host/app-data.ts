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
      return recordFiles(dir)
        .map((file) => readJson(path.join(dir, file)))
        .filter((record): record is SessionRecord => isSessionRecord(record, projectPath));
    },
    sessionIds(projectPath) {
      return recordFiles(projectDir(projectPath)).map((file) =>
        decodeURIComponent(file.slice(0, -".json".length)),
      );
    },
    saveSession(record) {
      writeJson(path.join(projectDir(record.projectPath), `${encodeURIComponent(record.id)}.json`), record);
    },
  };
}

/** The Session record files in a Project's folder, or none when it has none yet. */
function recordFiles(dir: string): string[] {
  try {
    return readdirSync(dir).filter((file) => file.endsWith(".json"));
  } catch {
    return [];
  }
}

/**
 * Whether `value` is a record of the Project's that the engine can show. A file of another
 * shape (hand-edited, or from a later Riffbook) is skipped rather than breaking the Project home.
 */
function isSessionRecord(value: unknown, projectPath: string): value is SessionRecord {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record.projectPath === projectPath &&
    typeof record.id === "string" &&
    (record.state === "Talking" || record.state === "Building" || record.state === "Done") &&
    typeof record.startedAt === "number" &&
    typeof record.playbook === "string" &&
    Array.isArray(record.jobs) &&
    (record.decisions === undefined || Array.isArray(record.decisions)) &&
    Array.isArray(record.transcript) &&
    record.transcript.every(
      (entry: unknown) =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as Record<string, unknown>).text === "string" &&
        typeof (entry as Record<string, unknown>).speaker === "string",
    )
  );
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
