import type { ProcessRunner } from "./process.js";
import { captureWorkspaceSnapshot, formatSnapshotForPrompt } from "./git.js";
import { newFeatureId, newQuestionId, newTurnId } from "./ids.js";
import {
  analysisPrompt,
  clarificationPrompt,
  implementerClarifyPrompt,
  implementPrompt,
  reviewPrompt,
} from "./prompts.js";
import { extractJsonObject, parseAnalystTurn, parseImplementerTurn } from "./protocol.js";
import { FeatureStore } from "./store.js";
import type {
  AgentAdapter,
  AnalystTurn,
  Feature,
  FeatureStatus,
  HumanPrompter,
  ImplementerTurn,
  OrchestratorHooks,
  Question,
  Spec,
} from "./types.js";

export interface OrchestratorOptions {
  store: FeatureStore;
  analyst: AgentAdapter;
  implementer: AgentAdapter;
  runner: ProcessRunner;
  human: HumanPrompter;
  timeoutMs?: number;
  hooks?: OrchestratorHooks;
}

export interface RunOptions {
  request: string;
  workspace: string;
  maxRounds?: number;
  title?: string;
}

const TERMINAL: FeatureStatus[] = ["approved", "max_rounds", "error"];

export class Orchestrator {
  private readonly store: FeatureStore;
  private readonly analyst: AgentAdapter;
  private readonly implementer: AgentAdapter;
  private readonly runner: ProcessRunner;
  private readonly human: HumanPrompter;
  private readonly timeoutMs: number;
  private readonly log: (message: string) => void;

  constructor(options: OrchestratorOptions) {
    this.store = options.store;
    this.analyst = options.analyst;
    this.implementer = options.implementer;
    this.runner = options.runner;
    this.human = options.human;
    this.timeoutMs = options.timeoutMs ?? 15 * 60 * 1000;
    this.log = options.hooks?.onLog ?? (() => undefined);
  }

  async start(options: RunOptions): Promise<Feature> {
    const now = isoNow();
    const id = newFeatureId(options.request);
    const feature: Feature = {
      id,
      title: options.title ?? options.request.slice(0, 80),
      request: options.request,
      status: "analyzing",
      createdAt: now,
      updatedAt: now,
      round: 0,
      maxRounds: options.maxRounds ?? 6,
      workspace: options.workspace,
      analyst: { adapter: this.analyst.id },
      implementer: { adapter: this.implementer.id },
      questions: [],
      turns: [],
    };
    await this.store.save(feature);
    this.log(`Created feature ${feature.id}`);
    return this.loop(feature);
  }

  async resume(id: string): Promise<Feature> {
    const feature = await this.store.load(id);
    if (feature.status === "approved") {
      this.log(`Feature ${id} is already approved.`);
      return feature;
    }
    if (feature.status === "error") {
      feature.status = feature.spec ? "implementing" : "analyzing";
      feature.error = undefined;
    }
    if (feature.status === "awaiting_human") {
      const remaining = unanswered(feature, "human");
      if (remaining.length === 0) {
        feature.status = nextStatusAfterHuman(feature);
      }
    }
    return this.loop(feature);
  }

  async answer(id: string, questionId: string, answer: string): Promise<Feature> {
    const feature = await this.store.load(id);
    const question = feature.questions.find((q) => q.id === questionId);
    if (!question) {
      throw new Error(`Question ${questionId} not found on feature ${id}`);
    }
    question.answer = answer;
    question.answeredAt = isoNow();
    appendTurn(feature, {
      role: "human",
      kind: "answer",
      prompt: question.text,
      output: answer,
      parsed: { questionId, answer },
    });
    if (unanswered(feature, "human").length === 0 && feature.status === "awaiting_human") {
      feature.status = nextStatusAfterHuman(feature);
    }
    feature.updatedAt = isoNow();
    await this.store.save(feature);
    return feature;
  }

  private async loop(feature: Feature): Promise<Feature> {
    try {
      while (!TERMINAL.includes(feature.status)) {
        if (feature.round >= feature.maxRounds) {
          feature.status = "max_rounds";
          feature.lastSummary = `Stopped after ${feature.maxRounds} rounds without approval.`;
          break;
        }

        const humanOpen = unanswered(feature, "human");
        if (humanOpen.length > 0) {
          const answered = await this.collectHuman(feature, humanOpen);
          if (!answered) {
            feature.status = "awaiting_human";
            break;
          }
        } else if (feature.status === "awaiting_human") {
          feature.status = nextStatusAfterHuman(feature);
        }

        if (!feature.spec || feature.status === "analyzing") {
          await this.runAnalyst(feature, "analysis");
          continue;
        }

        if (feature.status === "clarifying") {
          await this.runAnalyst(feature, "clarification");
          continue;
        }

        if (feature.status === "reviewing") {
          await this.runAnalyst(feature, "review");
          continue;
        }

        if (feature.status === "implementing") {
          const implementerOpen = unanswered(feature, "implementer");
          const analystAnswers = unansweredFrom(feature, "implementer", "analyst").filter((q) => q.answer);
          if (analystAnswers.length && !implementerOpen.length) {
            await this.runImplementer(feature, "continue");
          } else {
            await this.runImplementer(feature, "implement");
          }
          continue;
        }

        feature.status = feature.spec ? "implementing" : "analyzing";
      }
    } catch (err) {
      feature.status = "error";
      feature.error = err instanceof Error ? err.message : String(err);
      this.log(`Error: ${feature.error}`);
    }

    feature.updatedAt = isoNow();
    await this.store.save(feature);
    return feature;
  }

  private async collectHuman(feature: Feature, questions: Question[]): Promise<boolean> {
    if (!this.human.available()) return false;
    this.log(`Asking you ${questions.length} question(s).`);
    const answers = await this.human.ask(questions);
    let any = false;
    for (const question of questions) {
      const answer = answers[question.id]?.trim();
      if (!answer) continue;
      question.answer = answer;
      question.answeredAt = isoNow();
      appendTurn(feature, {
        role: "human",
        kind: "answer",
        prompt: question.text,
        output: answer,
        parsed: { questionId: question.id, answer },
      });
      any = true;
    }
    if (unanswered(feature, "human").length > 0) return false;
    if (any) feature.status = nextStatusAfterHuman(feature);
    return unanswered(feature, "human").length === 0;
  }

  private async runAnalyst(
    feature: Feature,
    kind: "analysis" | "clarification" | "review",
  ): Promise<void> {
    feature.round += 1;
    feature.status = kind === "review" ? "reviewing" : kind === "clarification" ? "clarifying" : "analyzing";
    this.log(`Round ${feature.round}: Codex (${kind})`);

    const prompt =
      kind === "analysis"
        ? analysisPrompt(feature)
        : kind === "clarification"
          ? clarificationPrompt(feature, incomingForAnalyst(feature))
          : reviewPrompt(feature, await this.diff(feature));

    const result = await this.analyst.run({
      workspace: feature.workspace,
      prompt,
      sessionId: feature.analyst.sessionId,
      artifactDir: this.store.artifactDir(feature.id),
      timeoutMs: this.timeoutMs,
    });

    feature.analyst.sessionId = result.sessionId ?? feature.analyst.sessionId;
    const parsed = parseAnalystTurn(extractJsonObject(result.text) ?? tryJson(result.text));
    applyAnalystTurn(feature, parsed);
    appendTurn(feature, {
      role: "analyst",
      kind,
      prompt,
      output: result.text,
      parsed,
      sessionId: result.sessionId,
      exitCode: result.exitCode,
    });

    this.log(`Analyst status: ${parsed.status}`);
  }

  private async runImplementer(
    feature: Feature,
    kind: "implement" | "continue",
  ): Promise<void> {
    feature.round += 1;
    feature.status = "implementing";
    this.log(`Round ${feature.round}: Copilot (${kind})`);

    const prompt =
      kind === "continue"
        ? implementerClarifyPrompt(feature, incomingForImplementer(feature))
        : implementPrompt(feature);

    const result = await this.implementer.run({
      workspace: feature.workspace,
      prompt,
      sessionId: feature.implementer.sessionId,
      artifactDir: this.store.artifactDir(feature.id),
      timeoutMs: this.timeoutMs,
    });

    feature.implementer.sessionId = result.sessionId ?? feature.implementer.sessionId;
    const parsed = parseImplementerTurn(result.text);
    applyImplementerTurn(feature, parsed);
    appendTurn(feature, {
      role: "implementer",
      kind,
      prompt,
      output: result.text,
      parsed,
      sessionId: result.sessionId,
      exitCode: result.exitCode,
    });

    this.log(`Implementer status: ${parsed.status}`);
  }

  private async diff(feature: Feature): Promise<string> {
    const snapshot = await captureWorkspaceSnapshot(feature.workspace, this.runner);
    return formatSnapshotForPrompt(snapshot);
  }
}

export function applyAnalystTurn(feature: Feature, turn: AnalystTurn): void {
  if (turn.kind === "analysis" || turn.kind === "clarification") {
    consumeQuestions(feature, "analyst", turn.summary || "(acknowledged by analyst)");
  }
  const spec: Spec = {
    title: turn.title || feature.spec?.title || feature.title,
    goals: turn.goals.length ? turn.goals : (feature.spec?.goals ?? []),
    acceptanceCriteria: turn.acceptance_criteria.length
      ? turn.acceptance_criteria
      : (feature.spec?.acceptanceCriteria ?? []),
    implementationPlan: turn.implementation_plan.length
      ? turn.implementation_plan
      : (feature.spec?.implementationPlan ?? []),
    risks: turn.risks.length ? turn.risks : (feature.spec?.risks ?? []),
  };
  if (spec.goals.length || spec.acceptanceCriteria.length || turn.title) {
    feature.spec = spec;
    if (turn.title) feature.title = turn.title;
  }
  feature.lastSummary = turn.summary || feature.lastSummary;
  feature.verdict = {
    passed: turn.passed_criteria,
    failed: turn.failed_criteria,
    followUps: turn.follow_ups,
  };
  mergeQuestions(
    feature,
    turn.questions.map((q) => ({
      id: q.id,
      from: "analyst" as const,
      to: q.to,
      text: q.text,
    })),
  );

  if (unanswered(feature, "human").length > 0 && turn.status === "need_answers") {
    feature.status = "awaiting_human";
    return;
  }

  switch (turn.status) {
    case "approved":
      feature.status = "approved";
      break;
    case "changes_requested":
      feature.status = "implementing";
      break;
    case "need_answers":
      feature.status = unanswered(feature, "implementer").length
        ? "implementing"
        : "awaiting_human";
      break;
    case "ready_to_implement":
    default:
      feature.status = "implementing";
      break;
  }
}

export function applyImplementerTurn(feature: Feature, turn: ImplementerTurn): void {
  consumeQuestions(
    feature,
    "implementer",
    turn.summary || "(addressed in implementation turn)",
  );
  feature.lastSummary = turn.summary || feature.lastSummary;
  mergeQuestions(
    feature,
    turn.questions.map((q) => ({
      id: q.id,
      from: "implementer" as const,
      to: q.to,
      text: q.text,
    })),
  );

  if (unanswered(feature, "human").length > 0) {
    feature.status = "awaiting_human";
    return;
  }
  if (unanswered(feature, "analyst").length > 0 || turn.status === "need_answers") {
    feature.status = "clarifying";
    return;
  }
  if (turn.status === "in_progress") {
    feature.status = "implementing";
    return;
  }
  feature.status = "reviewing";
}

function consumeQuestions(feature: Feature, to: Question["to"], answer: string): void {
  const now = isoNow();
  for (const question of feature.questions) {
    if (question.to === to && !question.answer) {
      question.answer = answer;
      question.answeredAt = now;
    }
  }
}

function mergeQuestions(
  feature: Feature,
  incoming: Array<Pick<Question, "id" | "from" | "to" | "text">>,
): void {
  const now = isoNow();
  incoming.forEach((item, index) => {
    const id = item.id?.trim() || newQuestionId(feature.questions.length + index);
    const existing = feature.questions.find((q) => q.id === id);
    if (existing) {
      if (!existing.answer) existing.text = item.text;
      return;
    }
    const duplicate = feature.questions.find(
      (q) => q.to === item.to && q.text.trim() === item.text.trim() && !q.answer,
    );
    if (duplicate) return;
    feature.questions.push({
      id,
      from: item.from,
      to: item.to,
      text: item.text,
      askedAt: now,
    });
  });
}

export function unanswered(feature: Feature, to: Question["to"]): Question[] {
  return feature.questions.filter((q) => q.to === to && !q.answer);
}

function unansweredFrom(
  feature: Feature,
  from: Question["from"],
  to: Question["to"],
): Question[] {
  return feature.questions.filter((q) => q.from === from && q.to === to);
}

function incomingForAnalyst(feature: Feature): Question[] {
  return feature.questions.filter(
    (q) =>
      (q.to === "analyst" && q.from === "implementer") ||
      (q.to === "human" && q.answer && q.from === "analyst"),
  );
}

function incomingForImplementer(feature: Feature): Question[] {
  return feature.questions.filter(
    (q) => q.from === "implementer" && Boolean(q.answer),
  );
}

function nextStatusAfterHuman(feature: Feature): FeatureStatus {
  const lastAgent = [...feature.turns].reverse().find((t) => t.role === "analyst" || t.role === "implementer");
  if (lastAgent?.role === "implementer") {
    if (unanswered(feature, "analyst").length) return "clarifying";
    return "implementing";
  }
  if (lastAgent?.kind === "review") return "reviewing";
  if (feature.spec) return "clarifying";
  return "analyzing";
}

function appendTurn(
  feature: Feature,
  turn: Omit<Feature["turns"][number], "id" | "at" | "round"> & { round?: number },
): void {
  feature.turns.push({
    id: newTurnId(),
    at: isoNow(),
    round: turn.round ?? feature.round,
    role: turn.role,
    kind: turn.kind,
    prompt: turn.prompt,
    output: turn.output,
    parsed: turn.parsed,
    sessionId: turn.sessionId,
    exitCode: turn.exitCode,
  });
}

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isoNow(): string {
  return new Date().toISOString();
}
