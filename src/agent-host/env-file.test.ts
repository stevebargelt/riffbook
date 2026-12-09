import { describe, expect, it } from "vitest";
import { parseEnvFile } from "./env-file";

describe("~/.config/riffbook/.env", () => {
  it("reads the voice loop spike's .env.local as it is", () => {
    const text = [
      "# Voice loop spike",
      "DEEPGRAM_API_KEY=dg-123",
      "",
      'AZURE_SPEECH_KEY="az 456"',
      "export AZURE_SPEECH_REGION='eastus'",
      "NOT A LINE",
      "OTHER=x # a comment",
    ].join("\r\n");

    expect(parseEnvFile(text)).toEqual({
      DEEPGRAM_API_KEY: "dg-123",
      AZURE_SPEECH_KEY: "az 456",
      AZURE_SPEECH_REGION: "eastus",
      OTHER: "x",
    });
  });

  it("lets a later line win", () => {
    expect(parseEnvFile("DEEPGRAM_API_KEY=old\nDEEPGRAM_API_KEY=new\n")).toEqual({ DEEPGRAM_API_KEY: "new" });
  });
});
