import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  BACKGROUND_CONTRACT,
  claudeExecutableOutsideAsar,
  CONDUCTOR_PROMPT,
  jobEnv,
  jobPlugins,
  missingJobPlugins,
  PROTOTYPE_CONTRACT,
  PATH_MARKER,
  pathFromShellOutput,
  PRINT_PATH,
  VOICE_CONTRACT,
} from "./job-setup";

describe("a Job's environment", () => {
  it("removes every variable that would replace the owner's Claude login", () => {
    const env = jobEnv(
      {
        HOME: "/Users/owner",
        ANTHROPIC_API_KEY: "sk-ant-key",
        ANTHROPIC_AUTH_TOKEN: "token",
        ANTHROPIC_PROFILE: "work",
        ANTHROPIC_MODEL: "sonnet",
      },
      undefined,
    );

    expect(env).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(env).not.toHaveProperty("ANTHROPIC_AUTH_TOKEN");
    expect(env).not.toHaveProperty("ANTHROPIC_PROFILE");
    expect(env).toMatchObject({ HOME: "/Users/owner", ANTHROPIC_MODEL: "sonnet" });
  });

  it("removes the owner's voice keys, even when they came from the real environment", () => {
    const env = jobEnv(
      { HOME: "/Users/owner", DEEPGRAM_API_KEY: "dg", AZURE_SPEECH_KEY: "az", AZURE_SPEECH_REGION: "eastus" },
      undefined,
    );

    expect(env).toEqual({ HOME: "/Users/owner" });
  });

  it("uses the login shell's PATH when it could be read, and keeps its own otherwise", () => {
    expect(jobEnv({ PATH: "/usr/bin:/bin" }, "/opt/homebrew/bin:/usr/bin:/bin").PATH).toBe(
      "/opt/homebrew/bin:/usr/bin:/bin",
    );
    expect(jobEnv({ PATH: "/usr/bin:/bin" }, undefined).PATH).toBe("/usr/bin:/bin");
  });

  it("leaves the agent host's own environment as it was", () => {
    const own = { ANTHROPIC_API_KEY: "sk-ant-key" };

    jobEnv(own, undefined);

    expect(own).toEqual({ ANTHROPIC_API_KEY: "sk-ant-key" });
  });
});

describe("the login shell's PATH", () => {
  it("is read from between the markers, whatever the owner's startup files print around it", () => {
    const output = `Welcome back!\n${PATH_MARKER}/opt/homebrew/bin:/Users/owner/.nvm/versions/node/v24/bin:/usr/bin${PATH_MARKER}\nbye`;

    expect(pathFromShellOutput(output)).toBe(
      "/opt/homebrew/bin:/Users/owner/.nvm/versions/node/v24/bin:/usr/bin",
    );
  });

  it("is not read from output that lacks the markers or holds an empty PATH", () => {
    expect(pathFromShellOutput("zsh: command not found: printf")).toBeUndefined();
    expect(pathFromShellOutput(`${PATH_MARKER}/usr/bin`)).toBeUndefined();
    expect(pathFromShellOutput(`${PATH_MARKER}${PATH_MARKER}`)).toBeUndefined();
  });

  it("is what a shell given the print command prints between the markers", () => {
    const output = execFileSync("/bin/sh", ["-c", PRINT_PATH], {
      encoding: "utf8",
      env: { PATH: "/opt/homebrew/bin:/usr/bin:/bin" },
    });

    expect(pathFromShellOutput(output)).toBe("/opt/homebrew/bin:/usr/bin:/bin");
  });
});

describe("the claude binary a Job runs", () => {
  it("is run from app.asar.unpacked when the packaged app finds it inside app.asar", () => {
    expect(
      claudeExecutableOutsideAsar(
        "/Applications/Riffbook.app/Contents/Resources/app.asar/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude",
      ),
    ).toBe(
      "/Applications/Riffbook.app/Contents/Resources/app.asar.unpacked/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude",
    );
  });

  it("is left to the Agent SDK outside a packaged app", () => {
    expect(
      claudeExecutableOutsideAsar(
        "/Users/owner/code/riffbook/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude",
      ),
    ).toBeUndefined();
    expect(claudeExecutableOutsideAsar("/Users/owner/app.asar.unpacked/claude")).toBeUndefined();
  });
});

describe("a Job's plugins", () => {
  const installed = JSON.stringify({
    version: 2,
    plugins: {
      "pstack@stevieb": [{ scope: "user", installPath: "/plugins/pstack/1.0.0" }],
      "other@claude-plugins-official": [{ scope: "user", installPath: "/plugins/other" }],
      "mattpocock-skills@claude-plugins-official": [
        { scope: "user", installPath: "/plugins/mattpocock-skills/2.1.0" },
        { scope: "project", installPath: "/plugins/mattpocock-skills/old" },
      ],
      "stevieb-kit@stevieb": [{ scope: "user", installPath: "/plugins/stevieb-kit/0.4.0" }],
    },
  });

  it("loads stevieb-kit, mattpocock-skills and pstack by path, and nothing else", () => {
    expect(jobPlugins(installed)).toEqual([
      { type: "local", path: "/plugins/stevieb-kit/0.4.0" },
      { type: "local", path: "/plugins/mattpocock-skills/2.1.0" },
      { type: "local", path: "/plugins/pstack/1.0.0" },
    ]);
  });

  it("leaves out a plugin that is not installed", () => {
    const onlyOne = JSON.stringify({
      plugins: { "mattpocock-skills@x": [{ installPath: "/plugins/mattpocock-skills" }] },
    });

    expect(jobPlugins(onlyOne)).toEqual([{ type: "local", path: "/plugins/mattpocock-skills" }]);
    expect(missingJobPlugins(onlyOne)).toEqual(["stevieb-kit", "pstack"]);
  });

  it("names every plugin missing when the file is missing, and none when all are installed", () => {
    expect(missingJobPlugins(null)).toEqual(["stevieb-kit", "mattpocock-skills", "pstack"]);
    expect(missingJobPlugins(installed)).toEqual([]);
  });

  it("loads none when the file is missing or unreadable", () => {
    expect(jobPlugins(null)).toEqual([]);
    expect(jobPlugins("not json")).toEqual([]);
    expect(jobPlugins("{}")).toEqual([]);
  });
});

describe("the voice contract", () => {
  it("routes every question through ask, resolves with drop, and answers direct questions behind the thinking cue", () => {
    expect(VOICE_CONTRACT).toContain("Every question for the owner goes through mcp__riff__ask");
    expect(VOICE_CONTRACT).toContain("mcp__riff__drop");
    expect(VOICE_CONTRACT).toContain("call mcp__riff__thinking FIRST");
    expect(VOICE_CONTRACT).toContain("then call mcp__riff__reply");
    expect(VOICE_CONTRACT).toContain(
      'Never edit files, except in a prototype folder that a message starting "Riffbook:"',
    );
  });
  it("leaves building a prototype to its own Job, and never says it lacks a folder (#109)", () => {
    expect(VOICE_CONTRACT).toContain(
      "A prototype the owner asks for is built by a prototype Job of its own, which Riffbook starts: you go on with the interview, and never say you build it or that you lack a folder to build it in.",
    );
  });
  it("leaves a turn meant for a background Job to that Job (#110)", () => {
    expect(VOICE_CONTRACT).toContain(
      'A turn telling a background Job to finish or wrap up ("finish the watering screen for now") reaches that Job too, and Riffbook tells the owner when it has finished: do not reply to it.',
    );
  });
  it('leaves "pull in main" to Riffbook, never telling the owner to pull it in themselves (#86)', () => {
    expect(VOICE_CONTRACT).toContain(
      '"Pull in main" ("rebase the prototype on main") is done by Riffbook, not you, and Riffbook tells the owner how it went: do not reply to it, and never tell the owner to pull it in or run git themselves.',
    );
  });
});

describe("the background Job contract (#110)", () => {
  it("has a Job call done once its purpose is done, and at once when the owner says to finish", () => {
    expect(BACKGROUND_CONTRACT).toContain("Call mcp__riff__done once, when your stated purpose is done");
    expect(BACKGROUND_CONTRACT).toContain(
      'When the owner tells you to finish, wrap up or stop for now ("finish the watering screen for now and say you are done"), call mcp__riff__done at once',
    );
  });
  it("names no prototype or screenshot, which a research Job has neither of", () => {
    expect(BACKGROUND_CONTRACT).not.toMatch(/prototype|screenshot/i);
  });
});

describe("the prototype Job contract (#110)", () => {
  it("tells a prototype Job when its round is done, and that its prototype runs on after it", () => {
    expect(PROTOTYPE_CONTRACT).toContain(
      "Your round is done once the prototype runs and shows what was asked: check with mcp__riff__screenshot, then call mcp__riff__done.",
    );
    expect(PROTOTYPE_CONTRACT).toContain(
      "The prototype keeps running in the Web view after you call done, and a later request about it starts a new Job in the same folder.",
    );
  });
});

describe("the Conductor's prompt", () => {
  it("takes the owner's overrides in plain words, typed or spoken and misheard, with by_owner true", () => {
    expect(CONDUCTOR_PROMPT).toContain('"let\'s grill this instead" switches, "stop the research" stops');
    expect(CONDUCTOR_PROMPT).toContain('"don\'t switch" pins (mcp__riff__pin)');
    expect(CONDUCTOR_PROMPT).toContain("Set by_owner to true only for these.");
    expect(CONDUCTOR_PROMPT).toContain("Most turns are spoken and transcribed");
  });

  it("switches the Web view's prototype and releases a held Ticket only at the owner's word", () => {
    expect(CONDUCTOR_PROMPT).toContain(
      'Switch it only when the owner asks to see another ("show me the settings one"): call mcp__riff__show_prototype',
    );
    expect(CONDUCTOR_PROMPT).toContain("Never switch it otherwise.");
    expect(CONDUCTOR_PROMPT).toContain("call mcp__riff__release_ticket with its number");
  });

  it("keeps a prototype past its Job, works on it again with its own purpose, and stops it only at the owner's word (#105)", () => {
    expect(CONDUCTOR_PROMPT).toContain(
      "A prototype keeps running after its Job finishes, until the owner stops it",
    );
    expect(CONDUCTOR_PROMPT).toContain(
      'start a prototype Job with that prototype\'s purpose, as your turn lists it under "Web view": it works on the same prototype, in its folder.',
    );
  });

  it("leaves a Job told to finish to finish itself, and stops neither it nor its prototype (#110)", () => {
    expect(CONDUCTOR_PROMPT).toContain(
      'When the owner tells a background Job to finish or wrap up ("finish the watering screen for now"), change nothing: the Job hears it and finishes itself, and its prototype runs on.',
    );
  });

  it('routes "pull in main" to its pull_in_main tool (#37)', () => {
    expect(CONDUCTOR_PROMPT).toContain('When they say to pull in main ("pull in main"');
    expect(CONDUCTOR_PROMPT).toContain("call mcp__riff__pull_in_main");
  });
  it("keeps its plain text out of the owner's hearing and its switch line for a switch (#79)", () => {
    expect(CONDUCTOR_PROMPT).toContain("it is shown in the Activity tab only, never said to the owner");
    expect(CONDUCTOR_PROMPT).toContain(
      "A switch's line is said only when the Interviewer changes to another Skill: never put a note to the owner in it.",
    );
  });
});
