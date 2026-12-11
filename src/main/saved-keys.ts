// The keys the owner saves in Voice settings, encrypted with Electron's `safeStorage` (the
// macOS Keychain holds its key) in Riffbook's app-data folder. Only the main process can use
// `safeStorage`, so it owns this file and hands the keys to the agent host.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { voiceKeys } from "../engine/keys";
import type { KeyValues } from "../engine/adapters";

/** The part of Electron's `safeStorage` the store uses. */
export interface Encryption {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

/** The encrypted file, in the app-data folder. */
export const SAVED_KEYS_FILE = "keys.enc";

/** The plain-JSON file an earlier Riffbook saved keys in, with its own names for them. */
export const OLD_KEYS_FILE = "keys.json";

/** Where an encrypted file that cannot be decrypted is moved before new keys are saved. */
export const UNREADABLE_KEYS_FILE = "keys.enc.unreadable";

/**
 * The saved keys in `appData`. `read` gives them, first moving any plain-JSON file an earlier
 * Riffbook left into the encrypted one and removing it (a `keys.json` it cannot read is left as
 * it is, and one it cannot move in is left to move at the next start). `save` writes them over those saved before, encrypted (an encrypted file it cannot
 * decrypt is first moved to `keys.enc.unreadable`, or `keys.enc.unreadable-2` and on when that is
 * taken, not written over), takes in and removes a `keys.json` still left, and gives back all the keys now saved; with no encryption to be had
 * (`canSave` is false) it saves nothing and throws why.
 */
export function savedKeys(
  appData: string,
  encryption: Encryption,
): { read(): KeyValues; canSave(): boolean; save(change: KeyValues): KeyValues } {
  const file = path.join(appData, SAVED_KEYS_FILE);
  const oldFile = path.join(appData, OLD_KEYS_FILE);

  /** The keys in the encrypted file: none when there is none, undefined when it cannot be decrypted. */
  const decrypted = (): KeyValues | undefined => {
    if (!existsSync(file)) return {};
    try {
      return voiceKeys(
        JSON.parse(encryption.decryptString(readFileSync(file))) as Record<string, string | undefined>,
      );
    } catch {
      return undefined;
    }
  };
  const readEncrypted = (): KeyValues => decrypted() ?? {};

  const write = (values: KeyValues) => {
    if (!encryption.isEncryptionAvailable())
      throw new Error("Riffbook cannot encrypt keys here, so it saved none.");
    mkdirSync(appData, { recursive: true });
    // A file it cannot decrypt now (the Keychain refused once, say) is moved aside, never
    // written over: the keys in it are not lost.
    if (decrypted() === undefined) renameSync(file, freeName(path.join(appData, UNREADABLE_KEYS_FILE)));
    const partial = `${file}.partial`;
    writeFileSync(partial, encryption.encryptString(JSON.stringify(values)), { mode: 0o600 });
    renameSync(partial, file);
  };

  return {
    read() {
      const saved = readEncrypted();
      if (!existsSync(oldFile)) return saved;
      const old = readOldKeys(oldFile);
      // Left in place, untouched, when it cannot be read: the keys in it are not lost.
      if (old === undefined) return saved;
      const merged = { ...old, ...saved };
      // Left in place, still plain, only when it cannot be encrypted: the keys are not lost.
      if (!encryption.isEncryptionAvailable()) return merged;
      try {
        write(merged);
      } catch {
        // Left in place when the encrypted file cannot be written: tried again at the next start.
        return merged;
      }
      rmSync(oldFile, { force: true });
      return merged;
    },
    canSave: () => encryption.isEncryptionAvailable(),
    save(change) {
      // A `keys.json` still here (moving it in failed at start) holds keys saved nowhere else.
      const old = existsSync(oldFile) ? readOldKeys(oldFile) : undefined;
      const values = { ...old, ...readEncrypted(), ...voiceKeys(change) };
      write(values);
      if (old !== undefined) rmSync(oldFile, { force: true });
      return values;
    },
  };
}

/** `file`, or the first of `file-2`, `file-3`, … that does not exist yet: nothing moved aside is written over. */
function freeName(file: string): string {
  let name = file;
  for (let n = 2; existsSync(name); n++) name = `${file}-${n}`;
  return name;
}

/**
 * The keys in an earlier Riffbook's `keys.json`: `deepgram`, `azureSpeech` and `azureRegion`.
 * Undefined when the file cannot be read as JSON.
 */
function readOldKeys(file: string): KeyValues | undefined {
  try {
    const old = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const text = (value: unknown) => (typeof value === "string" ? value : undefined);
    return voiceKeys({
      DEEPGRAM_API_KEY: text(old.deepgram),
      AZURE_SPEECH_KEY: text(old.azureSpeech),
      AZURE_SPEECH_REGION: text(old.azureRegion),
    });
  } catch {
    return undefined;
  }
}
