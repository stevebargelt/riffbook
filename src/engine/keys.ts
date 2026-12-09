// Where each of the owner's vendor keys comes from: the environment beats
// `~/.config/riffbook/.env`, which beats a key saved in Voice settings. A key from a higher
// place cannot be changed in Voice settings.

import type { KeyName, Keys, KeyValues } from "./adapters";
import type { KeySource, KeyStatus } from "./view-model";

/** The file a key can be set in, as Voice settings names it. */
export const KEY_FILE = "~/.config/riffbook/.env";

/** Every variable a vendor key is set in; none of them is ever given to a Job or a prototype. */
export const KEY_NAMES: readonly KeyName[] = ["DEEPGRAM_API_KEY", "AZURE_SPEECH_KEY", "AZURE_SPEECH_REGION"];

const ORDER = [
  ["environment", (keys: Keys) => keys.environment()],
  ["env-file", (keys: Keys) => keys.envFile()],
  ["saved", (keys: Keys) => keys.saved()],
] as const;

/** Only the vendor keys from `values` (an environment, say), each set and not blank. */
export function voiceKeys(values: Readonly<Record<string, string | undefined>>): KeyValues {
  const picked: KeyValues = {};
  for (const name of KEY_NAMES) {
    const value = values[name]?.trim();
    if (value) picked[name] = value;
  }
  return picked;
}

/**
 * The highest place that sets every one of `names`, and the values there. A pair (the Azure key
 * and its region) comes whole from one place, never half from each.
 */
function winner(keys: Keys, names: readonly KeyName[]): { source: KeySource; values: KeyValues } | undefined {
  for (const [source, read] of ORDER) {
    const values = voiceKeys(read(keys));
    if (names.every((name) => values[name])) return { source, values };
  }
  return undefined;
}

const DEEPGRAM: readonly KeyName[] = ["DEEPGRAM_API_KEY"];
const AZURE: readonly KeyName[] = ["AZURE_SPEECH_KEY", "AZURE_SPEECH_REGION"];

/** The Deepgram key to use, from wherever wins. */
export function deepgramKey(keys: Keys): string | undefined {
  return winner(keys, DEEPGRAM)?.values.DEEPGRAM_API_KEY;
}

/** The Azure Speech key and its region to use, from wherever wins. */
export function azureSpeechKey(keys: Keys): { key: string; region: string } | undefined {
  const values = winner(keys, AZURE)?.values;
  return values ? { key: values.AZURE_SPEECH_KEY!, region: values.AZURE_SPEECH_REGION! } : undefined;
}

/** What Voice settings shows for the Deepgram key. */
export function deepgramKeyStatus(keys: Keys): KeyStatus {
  return status(
    keys,
    winner(keys, DEEPGRAM)?.source,
    `No Deepgram key: set DEEPGRAM_API_KEY in ${KEY_FILE} or the environment`,
    "enter it here",
  );
}

/** What Voice settings shows for the Azure Speech key and region. */
export function azureSpeechKeyStatus(keys: Keys): KeyStatus {
  return status(
    keys,
    winner(keys, AZURE)?.source,
    `No Azure Speech key: set AZURE_SPEECH_KEY and AZURE_SPEECH_REGION in ${KEY_FILE} or the environment`,
    "enter them here",
  );
}

/** Where nothing can encrypt a key, none can be entered here, and a missing key's note says so. */
function status(keys: Keys, source: KeySource | undefined, missing: string, enter: string): KeyStatus {
  const canSave = keys.canSave();
  const note =
    source === "environment"
      ? "from the environment"
      : source === "env-file"
        ? `from ${KEY_FILE}`
        : source === "saved"
          ? "saved"
          : canSave
            ? `${missing}, or ${enter}.`
            : `${missing}; Riffbook cannot encrypt a key entered here.`;
  return { source, editable: canSave && (source === undefined || source === "saved"), note };
}
