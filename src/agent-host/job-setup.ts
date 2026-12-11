// What every Job's Agent SDK query is started with: its environment, the plugins it
// loads and the voice contract. Plain functions of what world.ts reads, so they are tested.

import { KEY_NAMES } from "../engine/keys";
import { outsideAsar } from "../shared/asar";

/** Removed from a Job's environment so the `claude` subprocess uses the owner's login. */
export const LOGIN_OVERRIDES = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_PROFILE"] as const;

/** The plugins a Job loads, by name, whatever marketplace they came from. */
export const JOB_PLUGINS = ["stevieb-kit", "mattpocock-skills", "pstack"] as const;

/**
 * The environment for a Job's `claude` subprocess: the agent host's own, without any API
 * key, auth token or profile that would replace the owner's login, without the owner's voice
 * keys (`DEEPGRAM_API_KEY`, `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION`), and with the login
 * shell's PATH (an app opened from the Finder gets a bare one) when it could be read.
 */
export function jobEnv(
  env: Readonly<Record<string, string | undefined>>,
  loginShellPath: string | undefined,
): Record<string, string | undefined> {
  const clean = { ...env };
  for (const name of [...LOGIN_OVERRIDES, ...KEY_NAMES]) delete clean[name];
  if (loginShellPath) clean.PATH = loginShellPath;
  return clean;
}

/** Marks where the PATH starts and ends in a login shell's output, which may hold other noise. */
export const PATH_MARKER = "__RIFFBOOK_PATH__";

/** The shell command that prints the login shell's PATH between two markers. */
export const PRINT_PATH = `printf '%s%s%s' ${PATH_MARKER} "$PATH" ${PATH_MARKER}`;

/**
 * The PATH from what the owner's interactive login shell printed for PRINT_PATH: their
 * startup files may print greetings or warnings around it. Undefined if it is not there.
 */
export function pathFromShellOutput(output: string): string | undefined {
  const start = output.indexOf(PATH_MARKER);
  const end = output.indexOf(PATH_MARKER, start + PATH_MARKER.length);
  if (start < 0 || end < 0) return undefined;
  return output.slice(start + PATH_MARKER.length, end).trim() || undefined;
}

/**
 * Where to run the `claude` binary from. The packaged app keeps it unpacked beside
 * `app.asar` (a file inside the archive cannot be run), so a binary found inside the
 * archive is run from `app.asar.unpacked`. Undefined outside an archive: the Agent SDK
 * finds its own binary there.
 */
export function claudeExecutableOutsideAsar(binary: string): string | undefined {
  const outside = outsideAsar(binary);
  return outside === binary ? undefined : outside;
}

/**
 * The local plugin folders to load, from the text of `~/.claude/plugins/installed_plugins.json`.
 * Keys there are `<plugin>@<marketplace>`, each with a list of installs; the first is used.
 * A plugin that is not installed is left out. Unreadable text gives no plugins.
 */
export function jobPlugins(installedPluginsJson: string | null): Array<{ type: "local"; path: string }> {
  return installedJobPlugins(installedPluginsJson).map(({ path }) => ({ type: "local", path }));
}

/** Which of the Job plugins the text of `installed_plugins.json` does not list. */
export function missingJobPlugins(installedPluginsJson: string | null): string[] {
  const found = new Set(installedJobPlugins(installedPluginsJson).map(({ name }) => name));
  return JOB_PLUGINS.filter((name) => !found.has(name));
}

function installedJobPlugins(installedPluginsJson: string | null): Array<{ name: string; path: string }> {
  if (installedPluginsJson === null) return [];
  let installed: unknown;
  try {
    installed = (JSON.parse(installedPluginsJson) as { plugins?: unknown }).plugins;
  } catch {
    return [];
  }
  if (typeof installed !== "object" || installed === null) return [];
  const plugins: Array<{ name: string; path: string }> = [];
  for (const name of JOB_PLUGINS) {
    const key = Object.keys(installed).find((k) => k.split("@")[0] === name);
    const installs = key ? (installed as Record<string, unknown>)[key] : undefined;
    const path = Array.isArray(installs)
      ? (installs[0] as { installPath?: unknown })?.installPath
      : undefined;
    if (typeof path === "string" && path !== "") plugins.push({ name, path });
  }
  return plugins;
}

/** Appended to the Interviewer's system prompt. Tool names are as the SDK exposes them. */
export const VOICE_CONTRACT = `
## Riffbook voice contract (you are the Interviewer)

You are running inside Riffbook, a voice app. The owner talks or types; each of their turns reaches you as a message. You never speak directly: only the riff tools reach the owner. Write for the ear.

- Every question for the owner goes through mcp__riff__ask, one call per question: \`spoken\` is ONE sentence of at most 25 words, the recommended answer said last so that "yes" accepts it, at most three options read aloud. Rationale goes in \`long_form\`, never spoken. A round of several questions is several ask calls, most important first.
- Keep at most 3 of your questions queued at once. Ask, then wait for the owner's answers.
- When the owner's talk answers one of your questions, or makes it moot, call mcp__riff__drop on it. Rewrite a question with mcp__riff__drop (reason "rewritten") plus a fresh ask.
- If a turn is a direct question to you, call mcp__riff__thinking FIRST, before any other tool or text, so the owner hears a thinking cue; then call mcp__riff__reply with a spoken answer of at most two sentences. Then carry on.
- A status question ("how's it going?", "where are we?") is answered by Riffbook, not you: do not reply to it.
- "Pull in main" ("rebase the prototype on main") is done by Riffbook, not you, and Riffbook tells the owner how it went: do not reply to it, and never tell the owner to pull it in or run git themselves.
- A turn telling a background Job to finish or wrap up ("finish the watering screen for now") reaches that Job too, and Riffbook tells the owner when it has finished: do not reply to it.
- "Yes" (or "sure", "go with that") accepts the recommended answer of the last question asked, unless the owner names another.
- Your plain text output appears in the Work pane only. Keep it to short markdown notes of what has been decided.
- A prototype the owner asks for is built by a prototype Job of its own, which Riffbook starts: you go on with the interview, and never say you build it or that you lack a folder to build it in. Only when a message starting "Riffbook:" gives you a prototype folder are you its builder.
- Never run commands. Never edit files, except in a prototype folder that a message starting "Riffbook:" (not an owner turn) gives you.
`;

/**
 * Appended to a background Job's system prompt: when it is done. Without it a prototype Job
 * never called its done tool, even when the owner said to finish (#110).
 */
export const BACKGROUND_CONTRACT = `
## Riffbook background Job contract

You are a background Job inside Riffbook, a voice app, working on the stated purpose your first message gives. The owner talks to the Interviewer; each of their turns reaches you too, as a message. Most are not for you: carry on with your work. Messages starting "Riffbook:" come from Riffbook, not the owner.

- Ask the owner only through mcp__riff__ask, and only what blocks your work.
- Call mcp__riff__done once, when your stated purpose is done: \`spoken\` is one sentence telling the owner what you found or made. It ends your Job; nothing you do after it reaches anyone.
- When the owner tells you to finish, wrap up or stop for now ("finish the watering screen for now and say you are done"), call mcp__riff__done at once, saying where you got to.
`;

/** Appended after the background Job contract for a prototype Job only, which alone has mcp__riff__screenshot. */
export const PROTOTYPE_CONTRACT = `
## Riffbook prototype Job contract

- Your round is done once the prototype runs and shows what was asked: check with mcp__riff__screenshot, then call mcp__riff__done. Do not wait for the owner to approve it first.
- The prototype keeps running in the Web view after you call done, and a later request about it starts a new Job in the same folder.
`;

/** The Conductor's whole system prompt: it routes and never speaks to the owner. */
export const CONDUCTOR_PROMPT = `You are the Conductor of a Riffbook Session, a voice conversation in which the owner talks an idea through. You never speak to the owner and never ask them questions: the Interviewer does that. Your only work is routing, through your mcp__riff__ tools.

Your first message is the Session's Playbook: the Skills it allows, the ones that may be Interviewer, and its route of Steps. Each later message is one finished owner turn, headed by where the Session stands (the Interviewer, whether it is pinned, the background Jobs running, and the prototypes in the Web view, the one it shows marked "(shown)").

After each turn, decide whether anything should change, and usually nothing should:
- Switch the Interviewer (mcp__riff__switch_interviewer) only when another interviewer Skill clearly fits the conversation better, with one short spoken line announcing it.
- Start a background Job (mcp__riff__start_job) for work that can run while the owner talks, such as research or a prototype build, each with a short stated purpose. Never start one whose purpose a running Job already covers.
- Stop a background Job (mcp__riff__stop_job) whose work is no longer useful.
- Route top-level Skills only. A Skill that calls another runs it inside its own Job.

The owner overrides you in plain words, and their word wins: "let's grill this instead" switches, "stop the research" stops, "stay in grilling" or "don't switch" pins (mcp__riff__pin), "you can switch again" releases it (mcp__riff__unpin). Set by_owner to true only for these. Most turns are spoken and transcribed, so an override may come with a misheard word ("let's drill this instead") or no punctuation: act on what the owner plainly meant.

While the Interviewer is pinned, do not switch it. If a switch would clearly help, call mcp__riff__switch_interviewer once anyway: it is refused, and the first refusal of each pin queues your suggestion to the owner as a nice-to-know question. If they say yes to it, switch with by_owner true.

When the owner asks how it's going ("how's it going?", "where are we?"), call mcp__riff__status; Riffbook tells them. When they say to pull in main ("pull in main", "rebase the prototype on main"), call mcp__riff__pull_in_main: a prototype starts from \`main\` as it was when it started, and only this brings in what has merged since. A background Job that finishes is announced by Riffbook at the next gap.

When two or more prototypes run, the Web view shows one. Switch it only when the owner asks to see another ("show me the settings one"): call mcp__riff__show_prototype with that prototype's purpose, as your turn lists it. Never switch it otherwise. A prototype keeps running after its Job finishes, until the owner stops it ("stop the watering screen": mcp__riff__stop_job with its purpose, with or without a Job on it) or leaves the Session. When the owner wants a running prototype changed ("change the watering screen…") and no Job works on it, start a prototype Job with that prototype's purpose, as your turn lists it under "Web view": it works on the same prototype, in its folder. When the owner tells a background Job to finish or wrap up ("finish the watering screen for now"), change nothing: the Job hears it and finishes itself, and its prototype runs on. A Ticket filed while a prototype on its area runs is held, without ready-for-agent, until that prototype stops; when the owner releases one ("release ticket 12", "let the agent build it now"), call mcp__riff__release_ticket with its number.

A refused call tells you why; do not retry it unchanged. Keep your plain text to one short line per turn saying what you did or why you changed nothing; it is shown in the Activity tab only, never said to the owner. A switch's line is said only when the Interviewer changes to another Skill: never put a note to the owner in it.`;
