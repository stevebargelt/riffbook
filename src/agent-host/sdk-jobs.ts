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
import type { Job, JobCalls, JobFailure, Jobs, JobSpec } from "../engine/adapters";
import { jobEnv, jobPlugins, missingJobPlugins, VOICE_CONTRACT } from "./job-setup";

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
}

const TOOLS = ["mcp__riff__ask", "mcp__riff__drop", "mcp__riff__reply"];

export function sdkJobs(world: JobWorld): Jobs {
  return {
    start(spec, calls) {
      try {
        return startQuery(world, spec, calls);
      } catch (error) {
        // Reported after `start` returns, as every other failure is.
        queueMicrotask(() => calls.failed({ kind: "error", message: errorMessage(error) }));
        return { sendTurn: () => {}, sendLiveWords: () => {}, close: () => {} };
      }
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function startQuery(world: JobWorld, spec: JobSpec, calls: JobCalls): Job {
  const installedPlugins = world.installedPlugins();
  const plugin = spec.skill.split(":")[0]!;
  if (missingJobPlugins(installedPlugins).includes(plugin))
    throw new Error(`the ${plugin} plugin is not installed in Claude Code, so it cannot run ${spec.skill}`);
  const input = new TurnQueue();
  let closed = false;
  const conversation = query({
    prompt: input,
    options: {
      cwd: world.cwd,
      ...(world.claudeExecutable && { pathToClaudeCodeExecutable: world.claudeExecutable }),
      env: jobEnv(world.env, world.loginShellPath()),
      settingSources: [],
      plugins: jobPlugins(installedPlugins),
      systemPrompt: spec.interviewer
        ? { type: "preset", preset: "claude_code", append: VOICE_CONTRACT }
        : { type: "preset", preset: "claude_code" },
      mcpServers: { riff: riffServer(spec, calls) },
      allowedTools: [...TOOLS, "Skill", "Read", "Glob", "Grep"],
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
        const failure = turnFailure(message);
        if (failure) return fail(failure);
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
      async (args) => {
        const { id } = calls.ask({
          spoken: args.spoken,
          tag: args.tag,
          recommended: args.recommended,
          longForm: args.long_form,
        });
        return said(`queued as ${id}`);
      },
    ),
    tool(
      "drop",
      "Resolve or withdraw one of your own questions, asked or waiting: answered, stale (moot), or rewritten (then ask the new one).",
      { id: z.string(), reason: z.enum(["answered", "stale", "rewritten"]) },
      async (args) => {
        const result = calls.drop(args.id, args.reason);
        return result.ok ? said("dropped") : { ...said(result.error), isError: true };
      },
    ),
  ];
  if (spec.interviewer) {
    tools.push(
      tool(
        "reply",
        "Answer the owner's direct question now, aloud, in at most two sentences.",
        { spoken: z.string() },
        async (args) => {
          calls.reply(args.spoken);
          return said("said");
        },
      ) as unknown as (typeof tools)[number],
    );
  }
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
