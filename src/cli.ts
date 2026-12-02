import { Command } from "commander";
import { resolve } from "node:path";
import { createAdapters } from "./adapters/registry.js";
import { formatDoctor, runDoctor } from "./doctor.js";
import { registerServeCommands } from "./mcp/cli.js";
import { SilentHumanPrompter, StdioHumanPrompter } from "./human.js";
import { Orchestrator } from "./orchestrator.js";
import { spawnRunner, type ProcessRunner } from "./process.js";
import { FeatureStore, bridgeRoot } from "./store.js";
import { renderTranscript } from "./transcript.js";
import type { Feature, HumanPrompter, Question } from "./types.js";

export interface CliIo {
  log: (message: string) => void;
  error: (message: string) => void;
  runner: ProcessRunner;
  human?: HumanPrompter;
  env?: NodeJS.ProcessEnv;
  /** Tests only: make Commander throw instead of calling process.exit. */
  exitOverride?: boolean;
}

export function createProgram(io: CliIo): Command {
  const env = io.env ?? process.env;
  const program = new Command();
  program
    .name("ai-bridge")
    .description(
      "Orchestrate ChatGPT (Codex CLI or chatgpt.com MCP) and Copilot CLI through a resumable feature conversation.",
    )
    .version("0.2.0");

  const addCommon = (cmd: Command): Command =>
    cmd
      .option("-C, --cwd <dir>", "target repository", env.AI_BRIDGE_CWD ?? ".")
      .option("--max-rounds <n>", "stop after this many agent turns", env.AI_BRIDGE_MAX_ROUNDS ?? "6")
      .option("--analyst <id>", "analyst adapter", env.AI_BRIDGE_ANALYST ?? "codex")
      .option("--implementer <id>", "implementer adapter", env.AI_BRIDGE_IMPLEMENTER ?? "copilot")
      .option("--codex-bin <path>", "Codex CLI binary", env.AI_BRIDGE_CODEX_BIN ?? "codex")
      .option("--copilot-bin <path>", "Copilot CLI binary", env.AI_BRIDGE_COPILOT_BIN ?? "copilot")
      .option("--codex-model <name>", "pass --model to Codex", env.AI_BRIDGE_CODEX_MODEL)
      .option("--copilot-model <name>", "pass --model to Copilot", env.AI_BRIDGE_COPILOT_MODEL)
      .option("--copilot-allow-all", "pass --allow-all-tools to Copilot", false)
      .option(
        "--copilot-allow-tool <tool>",
        "pass --allow-tool to Copilot (repeatable)",
        collect,
        [] as string[],
      )
      .option("--timeout-seconds <n>", "per-agent timeout", env.AI_BRIDGE_TIMEOUT_SECONDS ?? "900")
      .option("--no-interactive", "never prompt on stdin; pause for `ai-bridge answer` instead");

  addCommon(
    program
      .command("run")
      .description("Start a new feature conversation")
      .argument("<request...>", "feature request in natural language")
      .action(async (requestParts: string[], opts) => {
        const workspace = resolve(String(opts.cwd));
        const orchestrator = makeOrchestrator(io, env, opts, workspace);
        const feature = await orchestrator.start({
          request: requestParts.join(" "),
          workspace,
          maxRounds: Number(opts.maxRounds),
        });
        printFeature(io, feature, workspace);
        if (feature.status === "error") process.exitCode = 1;
      }),
  );

  addCommon(
    program
      .command("resume")
      .description("Continue an existing feature")
      .argument("<feature-id>", "id from .ai-bridge/features/")
      .action(async (featureId: string, opts) => {
        const workspace = resolve(String(opts.cwd));
        const orchestrator = makeOrchestrator(io, env, opts, workspace);
        const feature = await orchestrator.resume(featureId);
        printFeature(io, feature, workspace);
        if (feature.status === "error") process.exitCode = 1;
      }),
  );

  addCommon(
    program
      .command("answer")
      .description("Answer a human question, then optionally resume")
      .argument("<feature-id>", "feature id")
      .argument("<question-id>", "question id (q-1, ...)")
      .argument("<answer...>", "answer text")
      .option("--continue", "resume the loop after saving the answer", false)
      .action(async (featureId: string, questionId: string, answerParts: string[], opts) => {
        const workspace = resolve(String(opts.cwd));
        const orchestrator = makeOrchestrator(io, env, opts, workspace);
        await orchestrator.answer(featureId, questionId, answerParts.join(" "));
        if (opts.continue) {
          const feature = await orchestrator.resume(featureId);
          printFeature(io, feature, workspace);
        } else {
          const feature = await new FeatureStore(bridgeRoot(workspace)).load(featureId);
          printFeature(io, feature, workspace);
          io.log(`Saved answer for ${questionId}. Run: ai-bridge resume ${featureId}`);
        }
      }),
  );

  program
    .command("list")
    .description("List features in this workspace")
    .option("-C, --cwd <dir>", "target repository", env.AI_BRIDGE_CWD ?? ".")
    .action(async (opts) => {
      const workspace = resolve(String(opts.cwd));
      const features = await new FeatureStore(bridgeRoot(workspace)).list();
      if (features.length === 0) {
        io.log("No features in .ai-bridge/features/");
        return;
      }
      for (const feature of features) {
        io.log(
          `${feature.id}\t${feature.status}\tround ${feature.round}/${feature.maxRounds}\t${feature.title}`,
        );
      }
    });

  program
    .command("status")
    .description("Show one feature or all features")
    .argument("[feature-id]", "feature id")
    .option("-C, --cwd <dir>", "target repository", env.AI_BRIDGE_CWD ?? ".")
    .action(async (featureId: string | undefined, opts) => {
      const workspace = resolve(String(opts.cwd));
      const store = new FeatureStore(bridgeRoot(workspace));
      if (!featureId) {
        const features = await store.list();
        if (features.length === 0) {
          io.log("No features.");
          return;
        }
        for (const feature of features) {
          io.log(`${feature.id}: ${feature.status}`);
        }
        return;
      }
      const feature = await store.load(featureId);
      printFeature(io, feature, workspace);
    });

  program
    .command("thread")
    .alias("show")
    .description("Print the Markdown transcript")
    .argument("<feature-id>", "feature id")
    .option("-C, --cwd <dir>", "target repository", env.AI_BRIDGE_CWD ?? ".")
    .action(async (featureId: string, opts) => {
      const workspace = resolve(String(opts.cwd));
      const feature = await new FeatureStore(bridgeRoot(workspace)).load(featureId);
      io.log(renderTranscript(feature).trimEnd());
    });

  program
    .command("doctor")
    .description("Check that Codex and Copilot CLIs are installed and signed in")
    .option("--codex-bin <path>", "Codex CLI binary", env.AI_BRIDGE_CODEX_BIN ?? "codex")
    .option("--copilot-bin <path>", "Copilot CLI binary", env.AI_BRIDGE_COPILOT_BIN ?? "copilot")
    .action(async (opts) => {
      const checks = await runDoctor(io.runner, {
        codex: String(opts.codexBin),
        copilot: String(opts.copilotBin),
      });
      io.log(formatDoctor(checks));
      if (checks.some((check) => !check.ok)) process.exitCode = 1;
    });

  registerServeCommands(program, io);

  return program;
}

export async function runCli(
  argv: string[],
  io: Partial<CliIo> = {},
): Promise<void> {
  const full: CliIo = {
    log: io.log ?? ((message) => console.log(message)),
    error: io.error ?? ((message) => console.error(message)),
    runner: io.runner ?? spawnRunner,
    human: io.human,
    env: io.env,
    exitOverride: io.exitOverride,
  };
  const program = createProgram(full);
  if (full.exitOverride) program.exitOverride();
  program.configureOutput({
    writeOut: (str) => full.log(str.replace(/\n$/, "")),
    writeErr: (str) => full.error(str.replace(/\n$/, "")),
  });
  await program.parseAsync(argv);
}

function makeOrchestrator(
  io: CliIo,
  env: NodeJS.ProcessEnv,
  opts: Record<string, unknown>,
  workspace: string,
): Orchestrator {
  const allowTools = (opts.copilotAllowTool as string[] | undefined)?.filter(Boolean);
  const { analyst, implementer } = createAdapters({
    runner: io.runner,
    analyst: String(opts.analyst ?? "codex"),
    implementer: String(opts.implementer ?? "copilot"),
    codexBin: stringOrUndef(opts.codexBin),
    copilotBin: stringOrUndef(opts.copilotBin),
    codexModel: stringOrUndef(opts.codexModel) ?? env.AI_BRIDGE_CODEX_MODEL,
    copilotModel: stringOrUndef(opts.copilotModel) ?? env.AI_BRIDGE_COPILOT_MODEL,
    copilotAllowAllTools: Boolean(opts.copilotAllowAll),
    copilotAllowTools: allowTools && allowTools.length > 0 ? allowTools : undefined,
  });

  const interactive = opts.interactive !== false;
  const human =
    io.human ?? (interactive ? new StdioHumanPrompter() : new SilentHumanPrompter());

  return new Orchestrator({
    store: new FeatureStore(bridgeRoot(workspace)),
    analyst,
    implementer,
    runner: io.runner,
    human,
    timeoutMs: Number(opts.timeoutSeconds ?? 900) * 1000,
    hooks: {
      onLog: (message) => io.error(message),
    },
  });
}

function printFeature(io: CliIo, feature: Feature, workspace: string): void {
  io.log(`Feature: ${feature.id}`);
  io.log(`Status:  ${feature.status}`);
  io.log(`Rounds:  ${feature.round} / ${feature.maxRounds}`);
  io.log(`Title:   ${feature.title}`);
  if (feature.analyst.sessionId) io.log(`Codex:   ${feature.analyst.sessionId}`);
  if (feature.implementer.sessionId) io.log(`Copilot: ${feature.implementer.sessionId}`);
  io.log(`Files:   ${bridgeRoot(workspace)}/features/${feature.id}/`);
  if (feature.lastSummary) {
    io.log("");
    io.log(feature.lastSummary);
  }
  const openHuman = feature.questions.filter((q) => q.to === "human" && !q.answer);
  if (openHuman.length > 0) {
    io.log("");
    io.log("Human questions:");
    for (const question of openHuman) {
      io.log(formatQuestion(question));
    }
    io.log("");
    io.log("Answer with:");
    io.log(
      `  ai-bridge answer ${feature.id} ${openHuman[0]!.id} "your answer" --continue`,
    );
  }
  if (feature.error) {
    io.log("");
    io.log(`Error: ${feature.error}`);
  }
}

function formatQuestion(question: Question): string {
  return `  ${question.id} [${question.from} → ${question.to}] ${question.text}`;
}

function collect(value: string, previous: string[]): string[] {
  return previous.concat([value]);
}

function stringOrUndef(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value || undefined;
}
