import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { CopilotAdapter } from "../adapters/copilot.js";
import { captureWorkspaceSnapshot } from "../git.js";
import { newFeatureId, newTurnId } from "../ids.js";
import { applyImplementerTurn, unanswered } from "../orchestrator.js";
import type { ProcessRunner } from "../process.js";
import { implementerClarifyPrompt, implementPrompt } from "../prompts.js";
import { parseImplementerTurn } from "../protocol.js";
import { FeatureStore, bridgeRoot } from "../store.js";
import type { Feature, Question, Spec } from "../types.js";
import { findProject, PathEscapeError, type ProjectEntry } from "./allowlist.js";
import type { BridgeConfig } from "./config.js";
import { FeatureIndexStore } from "./index-file.js";
import { JobQueue } from "./jobs.js";
import { AuditLog, redactArgs } from "./logging.js";
import { listTopLevel, readProjectFile, searchCode } from "./search.js";

export interface StartFeatureArgs {
  project: string;
  title: string;
  request?: string;
  goals?: string[];
  acceptance_criteria: string[];
  implementation_plan?: string[];
  risks?: string[];
  extra_instructions?: string;
}

export class ChatGptBridge {
  readonly jobs = new JobQueue();
  private readonly index: FeatureIndexStore;
  readonly audit: AuditLog;

  constructor(
    readonly config: BridgeConfig,
    private readonly copilot: CopilotAdapter,
    private readonly runner: ProcessRunner,
  ) {
    this.index = new FeatureIndexStore(config.configDir);
    this.audit = new AuditLog(config.configDir);
  }

  projects(): ProjectEntry[] {
    return this.config.projects;
  }

  async listProjects(): Promise<unknown> {
    const rows = [];
    for (const project of this.config.projects) {
      let git = false;
      try {
        await stat(join(project.path, ".git"));
        git = true;
      } catch {
        git = false;
      }
      rows.push({ ...project, git });
    }
    return { projects: rows };
  }

  async getProjectOverview(projectId: string): Promise<unknown> {
    const project = findProject(this.config.projects, projectId);
    const top = await listTopLevel(project.path);
    let readme = "";
    for (const name of ["README.md", "README.txt", "readme.md"]) {
      try {
        readme = (await readFile(join(project.path, name), "utf8")).slice(0, 4000);
        break;
      } catch {
        // next
      }
    }
    return {
      ...project,
      topLevel: top.slice(0, 80),
      readmeExcerpt: readme || undefined,
    };
  }

  async readFile(
    projectId: string,
    path: string,
    offset?: number,
    limit?: number,
  ): Promise<unknown> {
    const project = findProject(this.config.projects, projectId);
    return readProjectFile(project.path, path, { offset, limit });
  }

  async searchCode(projectId: string, query: string, glob?: string): Promise<unknown> {
    const project = findProject(this.config.projects, projectId);
    const hits = await searchCode(project.path, query, { glob });
    return { query, hits, count: hits.length };
  }

  async startFeature(args: StartFeatureArgs): Promise<unknown> {
    const project = findProject(this.config.projects, args.project);
    if (args.acceptance_criteria.length === 0) {
      throw new Error("acceptance_criteria must contain at least one testable criterion");
    }
    const spec: Spec = {
      title: args.title,
      goals: args.goals ?? [],
      acceptanceCriteria: args.acceptance_criteria,
      implementationPlan: args.implementation_plan ?? [],
      risks: args.risks ?? [],
    };
    const request = [args.request ?? args.title, args.extra_instructions]
      .filter(Boolean)
      .join("\n\n");
    const now = isoNow();
    const feature: Feature = {
      id: newFeatureId(args.title),
      title: args.title,
      request,
      status: "implementing",
      createdAt: now,
      updatedAt: now,
      round: 0,
      maxRounds: 20,
      workspace: project.path,
      projectId: project.id,
      analyst: { adapter: "chatgpt" },
      implementer: { adapter: "copilot" },
      spec,
      questions: [],
      turns: [],
      job: { state: "running", startedAt: now },
    };
    const store = storeFor(project.path);
    await store.save(feature);
    await this.index.remember(feature.id, { projectId: project.id, workspace: project.path });
    this.kick(feature.id, "implement");
    return {
      feature_id: feature.id,
      project: project.id,
      status: "implementing",
      job: "running",
      message: "Copilot started in the background. Poll get_feature_status.",
    };
  }

  async getFeatureStatus(featureId: string): Promise<unknown> {
    const { feature } = await this.loadFeature(featureId);
    return summarize(feature, this.jobs.isRunning(feature.id));
  }

  async getPendingQuestions(featureId: string): Promise<unknown> {
    const { feature } = await this.loadFeature(featureId);
    const pending = feature.questions.filter((q) => !q.answer);
    return {
      feature_id: feature.id,
      jobRunning: this.jobs.isRunning(feature.id),
      questions: pending.map(publicQuestion),
    };
  }

  async answerQuestion(featureId: string, questionId: string, answer: string): Promise<unknown> {
    const { feature, store } = await this.loadFeature(featureId);
    if (this.jobs.isRunning(feature.id)) {
      throw new Error("Copilot is still running. Poll get_feature_status, then answer.");
    }
    const question = feature.questions.find((q) => q.id === questionId);
    if (!question) throw new Error(`Question ${questionId} not found`);
    if (question.answer) throw new Error(`Question ${questionId} is already answered`);
    question.answer = answer;
    question.answeredAt = isoNow();
    appendTurn(feature, {
      role: "analyst",
      kind: "answer",
      prompt: question.text,
      output: answer,
      parsed: { questionId, answer },
    });
    feature.status = "implementing";
    feature.updatedAt = isoNow();
    await store.save(feature);
    this.kick(feature.id, "continue");
    return {
      feature_id: feature.id,
      answered: questionId,
      job: "running",
      remaining: feature.questions.filter((q) => !q.answer).map((q) => q.id),
    };
  }

  async sendFollowup(featureId: string, instructions: string): Promise<unknown> {
    const { feature, store } = await this.loadFeature(featureId);
    if (this.jobs.isRunning(feature.id)) {
      throw new Error("Copilot is still running. Poll get_feature_status, then send follow-ups.");
    }
    const now = isoNow();
    for (const question of feature.questions) {
      if (question.to === "analyst" && !question.answer) {
        question.answer = instructions;
        question.answeredAt = now;
      }
    }
    feature.verdict = {
      passed: feature.verdict?.passed ?? [],
      failed: feature.verdict?.failed ?? [],
      followUps: [instructions],
    };
    feature.lastSummary = instructions;
    feature.status = "implementing";
    appendTurn(feature, {
      role: "analyst",
      kind: "followup",
      prompt: instructions,
      output: "queued for Copilot",
    });
    feature.updatedAt = now;
    await store.save(feature);
    this.kick(feature.id, "implement");
    return { feature_id: feature.id, job: "running" };
  }

  async getDiff(featureId: string): Promise<unknown> {
    const { feature } = await this.loadFeature(featureId);
    const snapshot = await captureWorkspaceSnapshot(feature.workspace, this.runner);
    return {
      feature_id: feature.id,
      jobRunning: this.jobs.isRunning(feature.id),
      truncated: snapshot.truncated,
      status: snapshot.status,
      diff: snapshot.diff,
    };
  }

  async approveFeature(featureId: string): Promise<unknown> {
    const { feature, store } = await this.loadFeature(featureId);
    if (this.jobs.isRunning(feature.id)) {
      throw new Error("Copilot is still running. Wait until get_feature_status shows it is idle.");
    }
    feature.status = "approved";
    feature.job = { ...(feature.job ?? { state: "idle" }), state: "idle", finishedAt: isoNow() };
    appendTurn(feature, {
      role: "analyst",
      kind: "approve",
      prompt: "approve_feature",
      output: "approved",
    });
    feature.updatedAt = isoNow();
    await store.save(feature);
    return { feature_id: feature.id, status: "approved" };
  }

  async listFeatures(): Promise<unknown> {
    const features = [];
    for (const project of this.config.projects) {
      const listed = await storeFor(project.path).list();
      for (const feature of listed) {
        features.push({
          ...summarize(feature, this.jobs.isRunning(feature.id)),
          project: project.id,
        });
      }
    }
    return { features };
  }

  async logged<T>(
    tool: string,
    args: Record<string, unknown>,
    work: () => Promise<T>,
  ): Promise<T> {
    const started = Date.now();
    try {
      const result = await work();
      await this.audit.write({
        at: isoNow(),
        tool,
        ok: true,
        durationMs: Date.now() - started,
        projectId: typeof args.project === "string" ? args.project : undefined,
        featureId: typeof args.feature_id === "string" ? args.feature_id : undefined,
        detail: redactArgs(args),
      });
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.audit.write({
        at: isoNow(),
        tool,
        ok: false,
        durationMs: Date.now() - started,
        error: message,
        projectId: typeof args.project === "string" ? args.project : undefined,
        featureId: typeof args.feature_id === "string" ? args.feature_id : undefined,
        detail: redactArgs(args),
      });
      throw err;
    }
  }

  kick(featureId: string, kind: "implement" | "continue"): void {
    const started = this.jobs.enqueue(featureId, () => this.runCopilot(featureId, kind));
    if (!started) {
      throw new Error("Copilot is already running for this feature");
    }
  }

  private async runCopilot(featureId: string, kind: "implement" | "continue"): Promise<void> {
    const { feature, store } = await this.loadFeature(featureId);
    const now = isoNow();
    feature.status = "implementing";
    feature.job = { state: "running", startedAt: now };
    feature.round += 1;
    await store.save(feature);

    try {
      const incoming = feature.questions.filter((q) => q.from === "implementer" && q.answer);
      const prompt =
        kind === "continue"
          ? implementerClarifyPrompt(feature, incoming)
          : implementPrompt(feature);
      const result = await this.copilot.run({
        workspace: feature.workspace,
        prompt,
        sessionId: feature.implementer.sessionId,
        artifactDir: store.artifactDir(feature.id),
        timeoutMs: this.config.timeoutMs,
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
      feature.job = { state: "idle", startedAt: now, finishedAt: isoNow() };
      feature.error = undefined;
    } catch (err) {
      feature.status = "error";
      feature.error = err instanceof Error ? err.message : String(err);
      feature.job = { state: "idle", startedAt: now, finishedAt: isoNow() };
    }
    feature.updatedAt = isoNow();
    await store.save(feature);
  }

  private async loadFeature(featureId: string): Promise<{ feature: Feature; store: FeatureStore }> {
    const index = await this.index.load();
    const remembered = index.features[featureId];
    if (remembered) {
      const store = storeFor(remembered.workspace);
      return { feature: await store.load(featureId), store };
    }
    for (const project of this.config.projects) {
      const store = storeFor(project.path);
      try {
        const feature = await store.load(featureId);
        return { feature, store };
      } catch {
        // next project
      }
    }
    throw new Error(`Feature not found: ${featureId}`);
  }
}

function storeFor(workspace: string): FeatureStore {
  return new FeatureStore(bridgeRoot(workspace));
}

function summarize(feature: Feature, jobRunning: boolean) {
  return {
    feature_id: feature.id,
    project: feature.projectId,
    title: feature.title,
    status: feature.status,
    job: jobRunning ? "running" : (feature.job?.state ?? "idle"),
    round: feature.round,
    summary: feature.lastSummary,
    error: feature.error,
    pending_questions: unansweredQuestions(feature).map(publicQuestion),
    spec: feature.spec,
  };
}

function unansweredQuestions(feature: Feature): Question[] {
  return feature.questions.filter((q) => !q.answer);
}

function publicQuestion(question: Question) {
  return {
    id: question.id,
    from: question.from,
    to: question.to,
    text: question.text,
  };
}

function appendTurn(
  feature: Feature,
  turn: Omit<Feature["turns"][number], "id" | "at" | "round">,
): void {
  feature.turns.push({
    id: newTurnId(),
    at: isoNow(),
    round: feature.round,
    role: turn.role,
    kind: turn.kind,
    prompt: turn.prompt,
    output: turn.output,
    parsed: turn.parsed,
    sessionId: turn.sessionId,
    exitCode: turn.exitCode,
  });
}

function isoNow(): string {
  return new Date().toISOString();
}

export function toolErrorMessage(err: unknown): string {
  if (err instanceof PathEscapeError) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

export { unanswered };
