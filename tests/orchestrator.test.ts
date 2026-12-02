import { describe, expect, it } from "vitest";
import { CodexAdapter } from "../src/adapters/codex.js";
import { CopilotAdapter } from "../src/adapters/copilot.js";
import { Orchestrator } from "../src/orchestrator.js";
import { FeatureStore, bridgeRoot } from "../src/store.js";
import type { AnalystTurn } from "../src/types.js";
import {
  analysisTurn,
  copilotDone,
  copilotQuestions,
  gitPassthrough,
  ok,
  reviewTurn,
  ScriptedHuman,
  scriptedRunner,
  tempWorkspace,
  writeLastMessage,
  type SpawnCall,
} from "./helpers.js";

async function makeOrchestrator(options: {
  handler: (command: string, args: string[]) => Promise<ReturnType<typeof ok>> | ReturnType<typeof ok>;
  human?: ScriptedHuman;
  calls?: SpawnCall[];
}) {
  const workspace = await tempWorkspace();
  const calls = options.calls ?? [];
  const runner = scriptedRunner(async (command, args) => {
    const git = await gitPassthrough(command, args);
    if (git) return git;
    return options.handler(command, args);
  }, calls);
  const store = new FeatureStore(bridgeRoot(workspace));
  const orchestrator = new Orchestrator({
    store,
    analyst: new CodexAdapter({ runner }),
    implementer: new CopilotAdapter({ runner }),
    runner,
    human: options.human ?? new ScriptedHuman("unavailable"),
    timeoutMs: 5_000,
  });
  return { workspace, store, orchestrator, calls };
}

async function respondCodex(args: string[], payload: AnalystTurn, threadId: string) {
  await writeLastMessage(args, payload);
  return ok(
    [
      JSON.stringify({ type: "thread.started", thread_id: threadId }),
      JSON.stringify({
        type: "item.completed",
        item: { id: "i", type: "agent_message", text: JSON.stringify(payload) },
      }),
    ].join("\n"),
  );
}

describe("Orchestrator", () => {
  it("runs analyze → implement → review and approves", async () => {
    const { workspace, store, orchestrator, calls } = await makeOrchestrator({
      handler: async (command, args) => {
        if (command === "codex") {
          const payload = args.includes("resume")
            ? reviewTurn()
            : analysisTurn();
          return respondCodex(args, payload, "thread-analyze");
        }
        if (command === "copilot") return ok(copilotDone());
        return ok();
      },
    });

    const feature = await orchestrator.start({
      request: "Add a health check endpoint",
      workspace,
      maxRounds: 6,
    });

    expect(feature.status).toBe("approved");
    expect(feature.spec?.acceptanceCriteria[0]).toMatch(/health/i);
    expect(feature.analyst.sessionId).toBe("thread-analyze");
    expect(feature.implementer.sessionId).toBeTruthy();
    expect(feature.turns.map((turn) => `${turn.role}:${turn.kind}`)).toEqual([
      "analyst:analysis",
      "implementer:implement",
      "analyst:review",
    ]);

    const loaded = await store.load(feature.id);
    expect(loaded.status).toBe("approved");
    expect(loaded.verdict?.passed.length).toBeGreaterThan(0);

    const codex = calls.filter((call) => call.command === "codex");
    expect(codex[0]!.args).not.toContain("resume");
    expect(codex[1]!.args).toContain("resume");
    expect(codex[1]!.args).toContain("thread-analyze");

    const copilot = calls.filter((call) => call.command === "copilot");
    expect(copilot).toHaveLength(1);
    expect(copilot[0]!.args[0]).toBe("--prompt");
    expect(copilot[0]!.args.some((arg) => arg.startsWith("--session-id="))).toBe(true);
  });

  it("pauses for human questions and resumes after answers", async () => {
    let codexCalls = 0;
    const { workspace, store, orchestrator } = await makeOrchestrator({
      handler: async (command, args) => {
        if (command === "codex") {
          codexCalls += 1;
          const payload =
            codexCalls === 1
              ? analysisTurn({
                  status: "need_answers",
                  questions: [
                    { id: "q-auth", to: "human", text: "Public or authenticated?" },
                  ],
                })
              : codexCalls === 2
                ? analysisTurn({
                    kind: "clarification",
                    status: "ready_to_implement",
                    summary: "Updated spec: public endpoint.",
                  })
                : reviewTurn();
          return respondCodex(args, payload, "thread-q");
        }
        if (command === "copilot") return ok(copilotDone());
        return ok();
      },
    });

    const paused = await orchestrator.start({
      request: "Add health check",
      workspace,
    });
    expect(paused.status).toBe("awaiting_human");
    expect(paused.questions[0]?.id).toBe("q-auth");

    await orchestrator.answer(paused.id, "q-auth", "Public");
    const resumed = await orchestrator.resume(paused.id);
    expect(resumed.status).toBe("approved");
    const q = (await store.load(paused.id)).questions.find((item) => item.id === "q-auth");
    expect(q?.answer).toBe("Public");
  });

  it("relays implementer questions to the analyst", async () => {
    let copilotCalls = 0;
    const { workspace, orchestrator } = await makeOrchestrator({
      handler: async (command, args) => {
        if (command === "codex") {
          if (!args.includes("resume")) {
            return respondCodex(args, analysisTurn(), "thread-relay");
          }
          const prompt = args.at(-1) ?? "";
          if (prompt.includes("Which router")) {
            return respondCodex(
              args,
              analysisTurn({
                kind: "clarification",
                status: "ready_to_implement",
                summary: "Use the existing HTTP router.",
              }),
              "thread-relay",
            );
          }
          return respondCodex(args, reviewTurn(), "thread-relay");
        }
        if (command === "copilot") {
          copilotCalls += 1;
          if (copilotCalls === 1) {
            return ok(
              copilotQuestions([
                { id: "q-router", to: "analyst", text: "Which router should I use?" },
              ]),
            );
          }
          return ok(copilotDone("Used existing router"));
        }
        return ok();
      },
    });

    const feature = await orchestrator.start({
      request: "Add health check",
      workspace,
      maxRounds: 8,
    });
    expect(feature.status).toBe("approved");
    expect(copilotCalls).toBe(2);
    expect(feature.questions.some((q) => q.id === "q-router")).toBe(true);
    expect(feature.turns.map((turn) => `${turn.role}:${turn.kind}`)).toContain(
      "analyst:clarification",
    );
  });

  it("sends review follow-ups back to the implementer", async () => {
    let reviews = 0;
    const { workspace, orchestrator } = await makeOrchestrator({
      handler: async (command, args) => {
        if (command === "codex") {
          if (!args.includes("resume")) {
            return respondCodex(args, analysisTurn(), "thread-rev");
          }
          reviews += 1;
          if (reviews === 1) {
            return respondCodex(
              args,
              reviewTurn({
                status: "changes_requested",
                summary: "Add a test.",
                follow_ups: ["Add a unit test for GET /health"],
                passed_criteria: [],
                failed_criteria: ["GET /health returns 200 with { ok: true }"],
              }),
              "thread-rev",
            );
          }
          return respondCodex(args, reviewTurn({ summary: "Looks good." }), "thread-rev");
        }
        if (command === "copilot") {
          const prompt = args[1] ?? "";
          if (prompt.includes("Add a unit test")) {
            return ok(copilotDone("Added unit test"));
          }
          return ok(copilotDone("Added route"));
        }
        return ok();
      },
    });

    const feature = await orchestrator.start({
      request: "Add health check",
      workspace,
      maxRounds: 8,
    });
    expect(feature.status).toBe("approved");
    expect(reviews).toBe(2);
    expect(feature.turns.filter((turn) => turn.role === "implementer")).toHaveLength(2);
  });

  it("stops at max-rounds", async () => {
    const { workspace, orchestrator } = await makeOrchestrator({
      handler: async (command, args) => {
        if (command === "codex") {
          return respondCodex(
            args,
            args.includes("resume")
              ? reviewTurn({
                  status: "changes_requested",
                  follow_ups: ["keep going"],
                  passed_criteria: [],
                  failed_criteria: ["not yet"],
                })
              : analysisTurn(),
            "thread-max",
          );
        }
        if (command === "copilot") return ok(copilotDone("partial"));
        return ok();
      },
    });

    const feature = await orchestrator.start({
      request: "Add health check",
      workspace,
      maxRounds: 3,
    });
    expect(feature.status).toBe("max_rounds");
    expect(feature.round).toBeGreaterThanOrEqual(3);
  });

  it("collects human answers interactively when the prompter is available", async () => {
    let codexCalls = 0;
    const { workspace, orchestrator } = await makeOrchestrator({
      human: new ScriptedHuman({ "q-auth": "Public" }),
      handler: async (command, args) => {
        if (command === "codex") {
          codexCalls += 1;
          const payload =
            codexCalls === 1
              ? analysisTurn({
                  status: "need_answers",
                  questions: [{ id: "q-auth", to: "human", text: "Auth?" }],
                })
              : codexCalls === 2
                ? analysisTurn({
                    kind: "clarification",
                    status: "ready_to_implement",
                    summary: "Public health check.",
                  })
                : reviewTurn();
          return respondCodex(args, payload, "thread-h");
        }
        if (command === "copilot") return ok(copilotDone());
        return ok();
      },
    });

    const feature = await orchestrator.start({
      request: "Add health check",
      workspace,
    });
    expect(feature.status).toBe("approved");
    expect(feature.questions[0]?.answer).toBe("Public");
    expect(feature.turns.some((turn) => turn.role === "human")).toBe(true);
  });
});
