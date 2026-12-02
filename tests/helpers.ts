import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProcessRunner, RunResult } from "../src/process.js";
import type { AnalystTurn, HumanPrompter, Question } from "../src/types.js";

export interface SpawnCall {
  command: string;
  args: string[];
  cwd?: string;
}

export function ok(stdout = "", stderr = ""): RunResult {
  return { stdout, stderr, exitCode: 0, signal: null };
}

export function fail(stderr: string, exitCode = 1): RunResult {
  return { stdout: "", stderr, exitCode, signal: null };
}

export async function tempWorkspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ai-bridge-"));
  await mkdir(join(dir, ".git"), { recursive: true });
  return dir;
}

export function scriptedRunner(
  handler: (command: string, args: string[], cwd?: string) => Promise<RunResult> | RunResult,
  calls?: SpawnCall[],
): ProcessRunner {
  return async (command, args, options) => {
    calls?.push({ command, args, cwd: options?.cwd });
    return handler(command, args, options?.cwd);
  };
}

export async function writeLastMessage(args: string[], payload: unknown): Promise<void> {
  const index = args.findIndex((arg) => arg === "--output-last-message" || arg === "-o");
  if (index === -1) return;
  const path = args[index + 1];
  if (!path) return;
  await writeFile(path, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

export function codexJsonl(threadId: string, message: unknown): string {
  const text = typeof message === "string" ? message : JSON.stringify(message);
  return [
    JSON.stringify({ type: "thread.started", thread_id: threadId }),
    JSON.stringify({ type: "turn.started" }),
    JSON.stringify({
      type: "item.completed",
      item: { id: "item_1", type: "agent_message", text },
    }),
    JSON.stringify({
      type: "turn.completed",
      usage: {
        input_tokens: 10,
        cached_input_tokens: 0,
        output_tokens: 10,
        reasoning_output_tokens: 0,
      },
    }),
  ].join("\n");
}

export function analysisTurn(overrides: Partial<AnalystTurn> = {}): AnalystTurn {
  return {
    kind: "analysis",
    status: "ready_to_implement",
    summary: "Spec is ready.",
    title: "Health check endpoint",
    goals: ["Expose GET /health"],
    acceptance_criteria: ["GET /health returns 200 with { ok: true }"],
    implementation_plan: ["Add route", "Add test"],
    risks: ["None"],
    questions: [],
    follow_ups: [],
    passed_criteria: [],
    failed_criteria: [],
    ...overrides,
  };
}

export function reviewTurn(overrides: Partial<AnalystTurn> = {}): AnalystTurn {
  return {
    kind: "review",
    status: "approved",
    summary: "Acceptance criteria met.",
    title: "Health check endpoint",
    goals: ["Expose GET /health"],
    acceptance_criteria: ["GET /health returns 200 with { ok: true }"],
    implementation_plan: ["Add route", "Add test"],
    risks: ["None"],
    questions: [],
    follow_ups: [],
    passed_criteria: ["GET /health returns 200 with { ok: true }"],
    failed_criteria: [],
    ...overrides,
  };
}

export function copilotDone(summary = "Implemented GET /health"): string {
  return [
    "I added the route.",
    "",
    "```ai-bridge",
    JSON.stringify(
      {
        status: "done",
        summary,
        questions: [],
        files_changed: ["src/health.ts"],
      },
      null,
      2,
    ),
    "```",
  ].join("\n");
}

export function copilotQuestions(
  questions: Array<{ id: string; to: "analyst" | "human"; text: string }>,
): string {
  return [
    "```ai-bridge",
    JSON.stringify({
      status: "need_answers",
      summary: "Need clarification before continuing.",
      questions,
      files_changed: [],
    }),
    "```",
  ].join("\n");
}

export class ScriptedHuman implements HumanPrompter {
  constructor(private readonly answers: Record<string, string> | "unavailable") {}

  available(): boolean {
    return this.answers !== "unavailable";
  }

  async ask(questions: Question[]): Promise<Record<string, string>> {
    if (this.answers === "unavailable") return {};
    const result: Record<string, string> = {};
    for (const question of questions) {
      if (this.answers[question.id]) result[question.id] = this.answers[question.id];
    }
    return result;
  }
}

export async function gitPassthrough(
  command: string,
  args: string[],
): Promise<RunResult | undefined> {
  if (command !== "git") return undefined;
  if (args[0] === "status") return ok("");
  if (args[0] === "diff") return ok("diff --git a/src/health.ts b/src/health.ts");
  if (args[0] === "ls-files") return ok("src/health.ts");
  return ok("");
}
