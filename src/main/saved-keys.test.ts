import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { savedKeys, type Encryption } from "./saved-keys";

/**
 * Stands in for Electron's `safeStorage`: reverses and tags the text, so what is on disk is not
 * the plain key, and fails to decrypt anything it did not encrypt, as the real one does.
 */
function standInSafeStorage(available = true): Encryption {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => Buffer.from(`enc:${[...plain].reverse().join("")}`),
    decryptString(encrypted) {
      const text = encrypted.toString();
      if (!text.startsWith("enc:")) throw new Error("Error while decrypting the ciphertext");
      return [...text.slice(4)].reverse().join("");
    },
  };
}

const appDataDir = () => mkdtempSync(path.join(tmpdir(), "riffbook-keys-"));

describe("keys saved in Voice settings", () => {
  it("are encrypted on disk, readable only by the owner, and read back", () => {
    const appData = appDataDir();
    const store = savedKeys(appData, standInSafeStorage());

    store.save({ DEEPGRAM_API_KEY: "dg-secret" });
    // Each save gives back every key now saved, for the agent host to hold.
    expect(store.save({ AZURE_SPEECH_KEY: "az-secret", AZURE_SPEECH_REGION: "westeurope" })).toEqual({
      DEEPGRAM_API_KEY: "dg-secret",
      AZURE_SPEECH_KEY: "az-secret",
      AZURE_SPEECH_REGION: "westeurope",
    });

    const file = path.join(appData, "keys.enc");
    expect(readFileSync(file, "utf8")).not.toContain("dg-secret");
    expect(readFileSync(file, "utf8")).not.toContain("az-secret");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(savedKeys(appData, standInSafeStorage()).read()).toEqual({
      DEEPGRAM_API_KEY: "dg-secret",
      AZURE_SPEECH_KEY: "az-secret",
      AZURE_SPEECH_REGION: "westeurope",
    });
  });

  it("moves an earlier Riffbook's plain-JSON keys into the encrypted file, once, and removes it", () => {
    const appData = appDataDir();
    const old = path.join(appData, "keys.json");
    writeFileSync(old, JSON.stringify({ deepgram: "dg-old", azureSpeech: "az-old", azureRegion: "eastus" }));

    const keys = savedKeys(appData, standInSafeStorage()).read();

    const expected = {
      DEEPGRAM_API_KEY: "dg-old",
      AZURE_SPEECH_KEY: "az-old",
      AZURE_SPEECH_REGION: "eastus",
    };
    expect(keys).toEqual(expected);
    expect(existsSync(old)).toBe(false);
    expect(readFileSync(path.join(appData, "keys.enc"), "utf8")).not.toContain("dg-old");
    expect(savedKeys(appData, standInSafeStorage()).read()).toEqual(expected);
  });

  it("keeps the plain-JSON keys, unmoved, where nothing can encrypt them, and saves nothing unencrypted", () => {
    const appData = appDataDir();
    const old = path.join(appData, "keys.json");
    writeFileSync(old, JSON.stringify({ deepgram: "dg-old" }));
    const store = savedKeys(appData, standInSafeStorage(false));

    expect(store.read()).toEqual({ DEEPGRAM_API_KEY: "dg-old" });
    expect(existsSync(old)).toBe(true);
    expect(store.canSave()).toBe(false);
    expect(() => store.save({ DEEPGRAM_API_KEY: "dg-new" })).toThrow(/cannot encrypt/);
    expect(existsSync(path.join(appData, "keys.enc"))).toBe(false);
  });

  it("still reads every key, and keeps the plain-JSON file, when moving it in cannot be written", () => {
    const appData = appDataDir();
    savedKeys(appData, standInSafeStorage()).save({ DEEPGRAM_API_KEY: "dg-saved" });
    const old = path.join(appData, "keys.json");
    writeFileSync(old, JSON.stringify({ azureSpeech: "az-old", azureRegion: "eastus" }));
    // The Keychain refuses to encrypt this time, as `safeStorage.encryptString` can.
    const refusing: Encryption = {
      ...standInSafeStorage(),
      encryptString: () => {
        throw new Error("Error while encrypting the text provided");
      },
    };

    expect(savedKeys(appData, refusing).read()).toEqual({
      DEEPGRAM_API_KEY: "dg-saved",
      AZURE_SPEECH_KEY: "az-old",
      AZURE_SPEECH_REGION: "eastus",
    });
    expect(existsSync(old)).toBe(true);
    expect(savedKeys(appData, standInSafeStorage()).read()).toEqual({
      DEEPGRAM_API_KEY: "dg-saved",
      AZURE_SPEECH_KEY: "az-old",
      AZURE_SPEECH_REGION: "eastus",
    });
    expect(existsSync(old)).toBe(false);
  });

  it("keeps the keys of a plain-JSON file not yet moved in when another key is saved, and then removes it", () => {
    const appData = appDataDir();
    const old = path.join(appData, "keys.json");
    writeFileSync(old, JSON.stringify({ azureSpeech: "az-old", azureRegion: "eastus" }));

    // Moving it in at start failed, so it is still here when the owner saves a Deepgram key.
    expect(savedKeys(appData, standInSafeStorage()).save({ DEEPGRAM_API_KEY: "dg-new" })).toEqual({
      DEEPGRAM_API_KEY: "dg-new",
      AZURE_SPEECH_KEY: "az-old",
      AZURE_SPEECH_REGION: "eastus",
    });
    expect(existsSync(old)).toBe(false);
    expect(savedKeys(appData, standInSafeStorage()).read()).toEqual({
      DEEPGRAM_API_KEY: "dg-new",
      AZURE_SPEECH_KEY: "az-old",
      AZURE_SPEECH_REGION: "eastus",
    });
  });

  it("leaves a plain-JSON key file it cannot read where it is, so no key in it is lost", () => {
    const appData = appDataDir();
    const old = path.join(appData, "keys.json");
    writeFileSync(old, '{"deepgram": "dg-old"');

    expect(savedKeys(appData, standInSafeStorage()).read()).toEqual({});
    expect(readFileSync(old, "utf8")).toBe('{"deepgram": "dg-old"');
    expect(existsSync(path.join(appData, "keys.enc"))).toBe(false);
  });

  it("moves a file it cannot decrypt aside before saving or moving keys in, never writing over it", () => {
    const appData = appDataDir();
    const file = path.join(appData, "keys.enc");
    const aside = path.join(appData, "keys.enc.unreadable");
    writeFileSync(file, "sealed by a Keychain item it cannot reach");

    savedKeys(appData, standInSafeStorage()).save({ DEEPGRAM_API_KEY: "dg-new" });

    expect(readFileSync(aside, "utf8")).toBe("sealed by a Keychain item it cannot reach");
    expect(savedKeys(appData, standInSafeStorage()).read()).toEqual({ DEEPGRAM_API_KEY: "dg-new" });

    writeFileSync(file, "sealed again");
    writeFileSync(path.join(appData, "keys.json"), JSON.stringify({ deepgram: "dg-old" }));
    expect(savedKeys(appData, standInSafeStorage()).read()).toEqual({ DEEPGRAM_API_KEY: "dg-old" });
    // The first file moved aside is kept too.
    expect(readFileSync(aside, "utf8")).toBe("sealed by a Keychain item it cannot reach");
    expect(readFileSync(`${aside}-2`, "utf8")).toBe("sealed again");
  });

  it("reads no keys from a file it cannot decrypt, and has none before any is saved", () => {
    const appData = appDataDir();
    expect(savedKeys(appData, standInSafeStorage()).read()).toEqual({});

    writeFileSync(path.join(appData, "keys.enc"), "not ours");
    expect(savedKeys(appData, standInSafeStorage()).read()).toEqual({});
  });
});
