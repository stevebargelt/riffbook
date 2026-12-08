// What every Job's Agent SDK query is started with: its environment, the plugins it
// loads and the voice contract. Plain functions of what world.ts reads, so they are tested.

/** Removed from a Job's environment so the `claude` subprocess uses the owner's login. */
export const LOGIN_OVERRIDES = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_PROFILE"] as const;

/** The plugins a Job loads, by name, whatever marketplace they came from. */
export const JOB_PLUGINS = ["stevieb-kit", "mattpocock-skills", "pstack"] as const;

/**
 * The environment for a Job's `claude` subprocess: the agent host's own, without any API
 * key, auth token or profile that would replace the owner's login, and with the login
 * shell's PATH (an app opened from the Finder gets a bare one) when it could be read.
 */
export function jobEnv(
  env: Readonly<Record<string, string | undefined>>,
  loginShellPath: string | undefined,
): Record<string, string | undefined> {
  const clean = { ...env };
  for (const name of LOGIN_OVERRIDES) delete clean[name];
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
  const inside = /([\\/])app\.asar([\\/])/;
  return inside.test(binary) ? binary.replace(inside, "$1app.asar.unpacked$2") : undefined;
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
- If a turn is a direct question to you, call mcp__riff__reply FIRST, before any other tool or text, with a spoken answer of at most two sentences. Then carry on.
- "Yes" (or "sure", "go with that") accepts the recommended answer of the last question asked, unless the owner names another.
- Your plain text output appears in the Work pane only. Keep it to short markdown notes of what has been decided.
- Never edit files or run commands.
`;
