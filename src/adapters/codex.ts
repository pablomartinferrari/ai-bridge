import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProcessError, type ProcessRunner } from "../process.js";
import { extractJsonObject, parseCodexJsonl, tryParseJson } from "../protocol.js";
import { ANALYST_SCHEMA_FILENAME, analystTurnSchema } from "../schema.js";
import type { AgentAdapter, AgentRequest, AgentRunResult } from "../types.js";

export interface CodexAdapterOptions {
  bin?: string;
  runner: ProcessRunner;
  /** Defaults to read-only so the analyst inspects but does not edit. */
  sandbox?: "read-only" | "workspace-write" | "danger-full-access";
  model?: string;
}

/**
 * Analyst adapter wrapping OpenAI Codex CLI non-interactive mode.
 *
 * Verified against Codex CLI docs (learn.chatgpt.com, 2026):
 * - `codex exec` / `codex e` — non-interactive
 * - `--json` — JSONL events; first event is `thread.started` with `thread_id`
 * - `--output-schema FILE` — structured final message
 * - `--output-last-message FILE` / `-o` — write final message
 * - `--sandbox read-only | workspace-write | danger-full-access`
 * - `--ask-for-approval never` — do not pause for approvals
 * - `-C, --cd` — workspace directory
 * - `codex exec resume <SESSION_ID> PROMPT` — continue the same thread
 *   (`-C` / `--sandbox` must come *before* `resume`)
 *
 * `codex mcp-server` was removed; this adapter uses `codex exec` only.
 */
export class CodexAdapter implements AgentAdapter {
  readonly id = "codex";
  readonly role = "analyst" as const;
  readonly bin: string;
  private readonly runner: ProcessRunner;
  private readonly sandbox: NonNullable<CodexAdapterOptions["sandbox"]>;
  private readonly model?: string;

  constructor(options: CodexAdapterOptions) {
    this.bin = options.bin ?? "codex";
    this.runner = options.runner;
    this.sandbox = options.sandbox ?? "read-only";
    this.model = options.model;
  }

  async run(request: AgentRequest): Promise<AgentRunResult> {
    await mkdir(request.artifactDir, { recursive: true });
    const schemaPath = join(request.artifactDir, ANALYST_SCHEMA_FILENAME);
    const lastMessagePath = join(request.artifactDir, "codex-last-message.json");
    await writeFile(schemaPath, `${JSON.stringify(analystTurnSchema, null, 2)}\n`, "utf8");

    const args = this.buildArgs({
      workspace: request.workspace,
      schemaPath,
      lastMessagePath,
      sessionId: request.sessionId,
      prompt: request.prompt,
    });

    const result = await this.runner(this.bin, args, {
      cwd: request.workspace,
      timeoutMs: request.timeoutMs,
    });

    const parsed = parseCodexJsonl(result.stdout);
    const fileMessage = await readOptionalFile(lastMessagePath);
    const text =
      (fileMessage && fileMessage.trim()) ||
      parsed.lastMessage ||
      extractJsonObject(result.stdout)?.toString() ||
      result.stdout.trim();

    if (result.exitCode !== 0) {
      throw new ProcessError(
        this.bin,
        args,
        result,
        `codex exec failed (exit ${result.exitCode}): ${parsed.error ?? (result.stderr.trim() || result.stdout.trim())}`,
      );
    }

    return {
      text: typeof text === "string" ? text : JSON.stringify(text),
      sessionId: parsed.threadId ?? request.sessionId,
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.exitCode,
    };
  }

  buildArgs(input: {
    workspace: string;
    schemaPath: string;
    lastMessagePath: string;
    sessionId?: string;
    prompt: string;
  }): string[] {
    const args = [
      "exec",
      "--json",
      "--sandbox",
      this.sandbox,
      "--ask-for-approval",
      "never",
      "--output-schema",
      input.schemaPath,
      "--output-last-message",
      input.lastMessagePath,
      "-C",
      input.workspace,
    ];
    if (this.model) {
      args.push("--model", this.model);
    }
    if (input.sessionId) {
      args.push("resume", input.sessionId, input.prompt);
    } else {
      args.push(input.prompt);
    }
    return args;
  }
}

async function readOptionalFile(path: string): Promise<string | undefined> {
  try {
    const raw = await readFile(path, "utf8");
    const parsed = tryParseJson(raw);
    if (parsed !== undefined) {
      return typeof parsed === "string" ? parsed : JSON.stringify(parsed, null, 2);
    }
    return raw;
  } catch {
    return undefined;
  }
}
