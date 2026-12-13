// The real Jobs adapter: each Job is one long-lived Agent SDK `query()` in streaming-input
// mode, on the owner's `claude` login. Its questions reach the Session engine only through
// the in-process `riff` MCP server's `ask`, `drop` and `reply` tools. Not run in CI: the
// owner checks it live (see README, "Check the Interviewer live").

import {
  createSdkMcpServer,
  query,
  tool,
  type SDKMessage,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type {
  ConductorCalls,
  Job,
  JobCalls,
  JobFailure,
  Jobs,
  JobSpec,
  RouteResult,
} from "../engine/adapters";
import {
  BACKGROUND_CONTRACT,
  CONDUCTOR_PROMPT,
  jobEnv,
  jobPlugins,
  missingJobPlugins,
  PROTOTYPE_CONTRACT,
  VOICE_CONTRACT,
} from "./job-setup";
import { promised } from "../shared/promised";
import { prototypeWorktreeOf } from "./prototype-worktree";

/** What the adapter reads from the world, given to it by world.ts. */
export interface JobWorld {
  env: Readonly<Record<string, string | undefined>>;
  /** The login shell's PATH, or undefined if it could not be read. */
  loginShellPath(): string | undefined;
  /** The text of `~/.claude/plugins/installed_plugins.json`, or null if missing. */
  installedPlugins(): string | null;
  /** The `claude` binary to run, or undefined to let the Agent SDK find its own. */
  claudeExecutable: string | undefined;
  /** The folder Jobs run in. */
  cwd: string;
  /** The folder of every Session's prototype worktree: a prototype Job may write only in its own prototype's folder there. */
  prototypesDir: string;
  /** Folders no Job's file tools may read or write: where the owner's keys are. */
  hiddenDirs: string[];
}

const TOOLS = [
  "mcp__riff__ask",
  "mcp__riff__drop",
  "mcp__riff__thinking",
  "mcp__riff__reply",
  "mcp__riff__course",
  "mcp__riff__spec",
  "mcp__riff__ticket",
];
const CONDUCTOR_TOOLS = [
  "mcp__riff__start_job",
  "mcp__riff__stop_job",
  "mcp__riff__switch_interviewer",
  "mcp__riff__pin",
  "mcp__riff__unpin",
  "mcp__riff__status",
  "mcp__riff__show_prototype",
  "mcp__riff__release_ticket",
  "mcp__riff__pull_in_main",
];

export function sdkJobs(world: JobWorld): Jobs {
  return {
    start(spec, calls) {
      try {
        return startQuery(world, spec, calls);
      } catch (error) {
        // Reported after `start` returns, as every other failure is.
        queueMicrotask(() => calls.failed({ kind: "error", message: errorMessage(error) }));
        return { sendTurn: () => {}, sendLiveWords: () => {}, interrupt: () => {}, close: () => {} };
      }
    },
    startConductor(calls) {
      try {
        return startConductorQuery(world, calls);
      } catch (error) {
        queueMicrotask(() => calls.failed({ kind: "error", message: errorMessage(error) }));
        return { sendTurn: () => {}, sendLiveWords: () => {}, interrupt: () => {}, close: () => {} };
      }
    },
  };
}

/**
 * Deny rules for the file tools on each of `dirs` and all under it. Claude Code applies a `Read`
 * rule to every tool that reads files (Glob and Grep too) and an `Edit` rule to every one that edits.
 */
function hiddenFolderRules(dirs: string[]): string[] {
  return dirs.flatMap((dir) => ["Read", "Edit", "Write"].map((tool) => `${tool}(/${dir}/**)`));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function startQuery(world: JobWorld, spec: JobSpec, calls: JobCalls): Job {
  const installedPlugins = world.installedPlugins();
  const plugin = spec.skill.split(":")[0]!;
  if (missingJobPlugins(installedPlugins).includes(plugin))
    throw new Error(`the ${plugin} plugin is not installed in Claude Code, so it cannot run ${spec.skill}`);
  // A prototype Job may write only in its own prototype's folder, in the Session's worktree (#93).
  // A permission rule's `//` prefix makes its path absolute.
  const folder =
    spec.writesPrototypeOf && prototypeWorktreeOf(world.prototypesDir, spec.writesPrototypeOf).prototype;
  const writes = folder
    ? {
        tools: [`Edit(/${folder}/**)`, `Write(/${folder}/**)`, "mcp__riff__screenshot"],
        dirs: [world.prototypesDir],
      }
    : { tools: [], dirs: undefined };
  return runQuery(world, calls, () => calls.turnEnded(), {
    plugins: jobPlugins(installedPlugins),
    systemPrompt: spec.interviewer
      ? { type: "preset", preset: "claude_code", append: VOICE_CONTRACT }
      : {
          type: "preset",
          preset: "claude_code",
          append: folder ? BACKGROUND_CONTRACT + PROTOTYPE_CONTRACT : BACKGROUND_CONTRACT,
        },
    mcpServers: { riff: riffServer(spec, calls) },
    allowedTools: [
      ...TOOLS,
      ...(spec.interviewer ? [] : ["mcp__riff__done"]),
      "Skill",
      "Read",
      "Glob",
      "Grep",
      ...writes.tools,
    ],
    skills: spec.skills,
    ...(writes.dirs && { additionalDirectories: writes.dirs }),
  });
}

/** The Conductor runs no Skill and loads no plugins: it only routes, through its tools. */
function startConductorQuery(world: JobWorld, calls: ConductorCalls): Job {
  // Nothing waits for the Conductor's turns to end, so whether it is still at work goes nowhere.
  const routed = {
    text: (delta: string) => calls.text(delta),
    failed: (failure: JobFailure) => calls.failed(failure),
    working() {},
  };
  return runQuery(world, routed, () => {}, {
    plugins: [],
    systemPrompt: CONDUCTOR_PROMPT,
    mcpServers: { riff: conductorServer(calls) },
    allowedTools: CONDUCTOR_TOOLS,
    skills: [],
  });
}

type QueryOptions = NonNullable<Parameters<typeof query>[0]["options"]>;

/** Runs one query; `turnEnded` is called each time one of its turns ends without failing. */
function runQuery(
  world: JobWorld,
  calls: Pick<JobCalls, "text" | "working" | "failed">,
  turnEnded: () => void,
  options: Pick<
    QueryOptions,
    "plugins" | "systemPrompt" | "mcpServers" | "allowedTools" | "skills" | "additionalDirectories"
  >,
): Job {
  const input = new TurnQueue();
  let closed = false;
  const conversation = query({
    prompt: input,
    options: {
      ...options,
      cwd: world.cwd,
      ...(world.claudeExecutable && { pathToClaudeCodeExecutable: world.claudeExecutable }),
      env: jobEnv(world.env, world.loginShellPath()),
      settingSources: [],
      // A permission rule's `//` prefix makes its path absolute.
      disallowedTools: hiddenFolderRules(world.hiddenDirs),
      permissionMode: "dontAsk",
      includePartialMessages: true,
    },
  });

  const fail = (failure: JobFailure) => {
    if (closed) return;
    closed = true;
    calls.failed(failure);
  };
  void (async () => {
    let wroteText = false;
    try {
      for await (const message of conversation) {
        if (closed) break;
        calls.working();
        const failure = turnFailure(message);
        if (failure) return fail(failure);
        if (message.type === "result") turnEnded();
        const delta = textDelta(message);
        if (delta === undefined || (delta === BLOCK_BREAK && !wroteText)) continue;
        wroteText = true;
        calls.text(delta);
      }
      fail({ kind: "error", message: "the Agent SDK query ended" });
    } catch (error) {
      fail({ kind: "error", message: errorMessage(error) });
    }
  })();

  return {
    sendTurn(text) {
      input.push({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null });
    },
    // Every message on the streaming input starts a turn, and the Agent SDK has no message
    // that does not, so live words are not sent to the query yet.
    sendLiveWords() {},
    interrupt() {
      if (!closed) void conversation.interrupt().catch(() => {});
    },
    close() {
      closed = true;
      input.end();
      conversation.close();
    },
  };
}

function riffServer(spec: JobSpec, calls: JobCalls) {
  const said = (text: string) => ({ content: [{ type: "text" as const, text }] });
  const tools = [
    tool(
      "ask",
      "Queue ONE question to be asked aloud at the owner's next gap. spoken: one sentence, at most 25 words, recommended answer last, at most three options. long_form: the rationale, shown in the Questions tab, never spoken. Returns the question's id.",
      {
        spoken: z.string(),
        tag: z.enum(["blocking", "useful", "nice-to-know"]),
        recommended: z.string(),
        long_form: z.string(),
      },
      (args) =>
        promised(() => {
          const { id } = calls.ask({
            spoken: args.spoken,
            tag: args.tag,
            recommended: args.recommended,
            longForm: args.long_form,
          });
          return said(`queued as ${id}`);
        }),
    ),
    tool(
      "drop",
      "Resolve or withdraw one of your own questions, asked or waiting: answered, stale (moot), or rewritten (then ask the new one).",
      { id: z.string(), reason: z.enum(["answered", "stale", "rewritten"]) },
      (args) =>
        promised(() => {
          const result = calls.drop(args.id, args.reason);
          return result.ok ? said("dropped") : { ...said(result.error), isError: true };
        }),
    ),
    tool(
      "course",
      "Call this when you change course because of something the owner said: one short line saying what you now do instead and why. It is shown in the Activity tab.",
      { why: z.string() },
      (args) =>
        promised(() => {
          calls.changedCourse(args.why);
          return said("noted");
        }),
    ),
    tool(
      "spec",
      "Write the Session's Spec, the GitHub issue saying what should be built, as soon as there is something spec-like: its title and its WHOLE body in Markdown, each time. The first call asks the owner to confirm creating it on screen; after that each call rewrites it in place. One Spec per Session: never write a second one. A spoken yes never files anything.",
      { title: z.string(), body: z.string() },
      (args) =>
        promised(() => {
          const result = calls.writeSpec(args);
          return result.ok
            ? said("written; the owner confirms creating the Spec on screen if it is not filed yet")
            : { ...said(result.error), isError: true };
        }),
    ),
    tool(
      "ticket",
      "File ONE settled Ticket under the Spec (a clear question, acceptance criteria, no open decision): its title and body in Markdown. It goes on screen for the owner to confirm; then it is filed as a sub-issue of the Spec, released to the agent runner (or held, when it is in a running prototype's area) and announced aloud. Refused until the Spec is filed. A spoken yes never files it.",
      {
        title: z.string(),
        body: z.string(),
        prototype: z
          .string()
          .nullable()
          .describe(
            "The purpose of the running prototype whose area this Ticket is in (refused, naming them, if none runs with that purpose), or null. While that prototype runs, the Ticket is filed held, without ready-for-agent, until it stops or the owner releases it.",
          ),
      },
      (args) =>
        promised(() => {
          const result = calls.fileTicket(args);
          return result.ok
            ? said("waiting on the owner's on-screen confirm")
            : { ...said(result.error), isError: true };
        }),
    ),
  ];
  if (spec.writesPrototypeOf) {
    tools.push(
      tool(
        "screenshot",
        "See your prototype as the owner sees it in Riffbook's Web view: returns a PNG of its page now. Take one after your edits have had a moment to load.",
        {},
        async () => {
          const shot = await calls.screenshot();
          return shot.ok
            ? { content: [{ type: "image" as const, data: shot.png, mimeType: "image/png" }] }
            : { ...said(shot.error), isError: true };
        },
      ) as unknown as (typeof tools)[number],
    );
  }
  if (spec.interviewer) {
    tools.push(
      tool(
        "thinking",
        "Call this at once when the owner's turn is a direct question to you: the owner hears a soft thinking cue until your reply.",
        {},
        () =>
          promised(() => {
            calls.thinking();
            return said("cue playing");
          }),
      ) as unknown as (typeof tools)[number],
      tool(
        "reply",
        "Answer the owner's direct question now, aloud, in at most two sentences.",
        { spoken: z.string() },
        (args) =>
          promised(() => {
            calls.reply(args.spoken);
            return said("said");
          }),
      ) as unknown as (typeof tools)[number],
    );
  } else {
    tools.push(
      tool(
        "done",
        "Call this once, when your stated purpose is done: `spoken` is ONE sentence of at most 25 words telling the owner what you found or made. It is said aloud at the next gap, and your Job then ends.",
        { spoken: z.string() },
        (args) =>
          promised(() => {
            calls.finished(args.spoken);
            return said("announced at the next gap");
          }),
      ) as unknown as (typeof tools)[number],
    );
  }
  return createSdkMcpServer({ name: "riff", version: "1.0.0", tools });
}

function conductorServer(calls: ConductorCalls) {
  const answer = (route: () => RouteResult) =>
    promised(() => {
      const result = route();
      return result.ok
        ? { content: [{ type: "text" as const, text: "done" }] }
        : { content: [{ type: "text" as const, text: result.error }], isError: true };
    });
  const byOwner = z
    .boolean()
    .describe("true only when the owner asked for this in so many words; it is recorded as their Decision");
  const tools = [
    tool(
      "start_job",
      'Start a background Job on one Skill the Playbook allows, with a short stated purpose that names what, not the Skill ("Deepgram end-of-turn latency", "settings screen"): Riffbook already says the Skill beside it. Refused if a running Job has the same purpose. A prototype Job with a running prototype\'s purpose works on that prototype again, in its folder.',
      { skill: z.string(), purpose: z.string(), by_owner: byOwner },
      (args) =>
        answer(() => calls.startJob({ skill: args.skill, purpose: args.purpose, byOwner: args.by_owner })),
    ),
    tool(
      "stop_job",
      "Stop the running background Job with this purpose. With by_owner true, also stop the prototype with this purpose, which runs on after its Job finishes until the owner stops it.",
      { purpose: z.string(), by_owner: byOwner },
      (args) => answer(() => calls.stopJob({ purpose: args.purpose, byOwner: args.by_owner })),
    ),
    tool(
      "switch_interviewer",
      'Make another Playbook interviewer Skill the Interviewer. `line` is the one spoken line that announces it, said before its first question ("Switching to prototype; I\'ll sketch that while we talk"); restarting the same Skill after it stopped says no line, so leave `line` empty then. Refused while the Interviewer is pinned, unless the owner asked.',
      { skill: z.string(), line: z.string(), by_owner: byOwner },
      (args) =>
        answer(() => calls.switchInterviewer({ skill: args.skill, line: args.line, byOwner: args.by_owner })),
    ),
    tool(
      "pin",
      'The owner pins the Interviewer ("stay in grilling", "don\'t switch"). Give `skill` only when they name a different interviewer Skill, with `line` announcing the switch.',
      { skill: z.string().nullable(), line: z.string() },
      (args) => answer(() => calls.pin({ skill: args.skill, line: args.line })),
    ),
    tool("unpin", "The owner releases the pin on the Interviewer.", {}, () => answer(() => calls.unpin())),
    tool(
      "status",
      'The owner asked how it\'s going ("how\'s it going?", "where are we?"): Riffbook tells them aloud where the Interviewer and each background Job stand.',
      {},
      () => answer(() => calls.status()),
    ),
    tool(
      "show_prototype",
      'The owner asked to see another running prototype ("show me the settings one"): the Web view shows the one whose Job has this purpose, one of those your turn lists under "Web view". It never switches on its own.',
      { purpose: z.string() },
      (args) => answer(() => calls.showPrototype({ purpose: args.purpose })),
    ),
    tool(
      "release_ticket",
      'The owner releases a held Ticket ("release ticket 12", "let the agent build the watering one"): it gets ready-for-agent now, though its prototype still runs.',
      { number: z.number().int() },
      (args) => answer(() => calls.releaseTicket({ number: args.number })),
    ),
    tool(
      "pull_in_main",
      'The owner said to pull in main ("pull in main", "rebase on main"): Riffbook rebases each running prototype\'s branch onto `main` as it is now and tells the owner how it went. Refused while no prototype runs.',
      {},
      () => answer(() => calls.pullInMain()),
    ),
  ];
  return createSdkMcpServer({ name: "riff", version: "1.0.0", tools });
}

/**
 * A missing or refused login ends the Job, and Riffbook asks the owner to sign in in a
 * terminal: the `claude` subprocess has no terminal, so it never shows a sign-in screen.
 * Any other turn that ends on an error (rate limit, billing, server error…) ends the Job
 * too, with the error, so the owner is told rather than left waiting.
 */
function turnFailure(message: SDKMessage): JobFailure | undefined {
  if (message.type === "assistant" && message.error === "authentication_failed")
    return { kind: "not-logged-in" };
  if (message.type !== "result" || !message.is_error) return undefined;
  if (message.subtype !== "success")
    return { kind: "error", message: message.errors.join("; ") || message.subtype };
  if (/\/login|not logged in/i.test(message.result)) return { kind: "not-logged-in" };
  // A success marked as an error only for unchecked permission denials is not a failure.
  if (message.permission_denials.length > 0) return undefined;
  return { kind: "error", message: message.result || "the turn ended on an error" };
}

const BLOCK_BREAK = "\n\n";

/** Streamed text, with a blank line before each text block after the first. */
function textDelta(message: SDKMessage): string | undefined {
  if (message.type !== "stream_event" || message.parent_tool_use_id !== null) return undefined;
  const event = message.event;
  if (event.type === "content_block_start" && event.content_block.type === "text") return BLOCK_BREAK;
  if (event.type === "content_block_delta" && event.delta.type === "text_delta") return event.delta.text;
  return undefined;
}

/** The streaming input: turns are queued until the query reads them. */
class TurnQueue implements AsyncIterable<SDKUserMessage> {
  private pending: SDKUserMessage[] = [];
  private wake: (() => void) | undefined;
  private ended = false;

  push(message: SDKUserMessage): void {
    if (this.ended) return;
    this.pending.push(message);
    this.wake?.();
  }

  end(): void {
    this.ended = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    for (;;) {
      const next = this.pending.shift();
      if (next) {
        yield next;
        continue;
      }
      if (this.ended) return;
      await new Promise<void>((resolve) => (this.wake = resolve));
      this.wake = undefined;
    }
  }
}
