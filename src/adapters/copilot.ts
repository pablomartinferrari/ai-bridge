import { ProcessError, type ProcessRunner } from "../process.js";
import { extractResumeId } from "../protocol.js";
import { newSessionId } from "../ids.js";
import type { AgentAdapter, AgentRequest, AgentRunResult } from "../types.js";

export interface CopilotAdapterOptions {
  bin?: string;
  runner: ProcessRunner;
  /** Default: write + shell. Copilot still honors deny/enterprise policy. */
  allowTools?: string[];
  allowAllTools?: boolean;
  model?: string;
  extraArgs?: string[];
}

/**
 * Implementer adapter wrapping GitHub Copilot CLI prompt mode.
 *
 * Verified against GitHub Copilot CLI docs (2026):
 * - `-p` / `--prompt` — non-interactive one-shot; exits when done
 * - `--session-id=<uuid>` — start (or resume) a known session id
 * - `--resume=<id>` — continue a previous session (conflicts with `--continue`)
 * - `--no-ask-user` — disable the interactive ask_user tool
 * - `-s` / `--silent` — suppress session metadata for scripting
 * - `--allow-tool=TOOL` — grant tools without prompting
 * - `--allow-all-tools` — blanket tool permission (optional)
 * - `-C <dir>` — working directory
 * - `--trust-folder <dir>` — trust a folder for prompt-mode sessions
 *
 * Copilot cannot emit `--output-schema`, so the prompt requires an `ai-bridge`
 * JSON fence that the orchestrator parses.
 */
export class CopilotAdapter implements AgentAdapter {
  readonly id = "copilot";
  readonly role = "implementer" as const;
  readonly bin: string;
  private readonly runner: ProcessRunner;
  private readonly allowTools: string[];
  private readonly allowAllTools: boolean;
  private readonly model?: string;
  private readonly extraArgs: string[];

  constructor(options: CopilotAdapterOptions) {
    this.bin = options.bin ?? "copilot";
    this.runner = options.runner;
    this.allowTools = options.allowTools ?? ["write", "shell"];
    this.allowAllTools = options.allowAllTools ?? false;
    this.model = options.model;
    this.extraArgs = options.extraArgs ?? [];
  }

  async run(request: AgentRequest): Promise<AgentRunResult> {
    const sessionId = request.sessionId ?? newSessionId();
    const args = this.buildArgs({
      workspace: request.workspace,
      prompt: request.prompt,
      sessionId,
      resume: Boolean(request.sessionId),
    });

    const result = await this.runner(this.bin, args, {
      cwd: request.workspace,
      timeoutMs: request.timeoutMs,
    });

    if (result.exitCode !== 0) {
      throw new ProcessError(
        this.bin,
        args,
        result,
        `copilot failed (exit ${result.exitCode}): ${result.stderr.trim() || result.stdout.trim()}`,
      );
    }

    const combined = `${result.stdout}\n${result.stderr}`;
    return {
      text: result.stdout.trim() || result.stderr.trim(),
      sessionId: extractResumeId(combined) ?? sessionId,
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.exitCode,
    };
  }

  buildArgs(input: {
    workspace: string;
    prompt: string;
    sessionId: string;
    resume: boolean;
  }): string[] {
    const args = [
      "--prompt",
      input.prompt,
      "-C",
      input.workspace,
      "--no-ask-user",
      "--silent",
      "--trust-folder",
      input.workspace,
    ];

    if (input.resume) {
      args.push(`--resume=${input.sessionId}`);
    } else {
      args.push(`--session-id=${input.sessionId}`);
    }

    if (this.allowAllTools) {
      args.push("--allow-all-tools");
    } else {
      for (const tool of this.allowTools) {
        args.push(`--allow-tool=${tool}`);
      }
    }

    if (this.model) {
      args.push("--model", this.model);
    }

    args.push(...this.extraArgs);
    return args;
  }
}
