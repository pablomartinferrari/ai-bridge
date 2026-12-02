export type FeatureStatus =
  | "analyzing"
  | "implementing"
  | "clarifying"
  | "reviewing"
  | "awaiting_human"
  | "approved"
  | "max_rounds"
  | "error";

export type AgentRole = "analyst" | "implementer" | "human" | "orchestrator";

export type AnalystKind = "analysis" | "clarification" | "review";

export type AnalystStatus =
  | "need_answers"
  | "ready_to_implement"
  | "changes_requested"
  | "approved";

export type ImplementerStatus = "need_answers" | "in_progress" | "done";

export type QuestionTarget = "analyst" | "implementer" | "human";

export interface Question {
  id: string;
  from: AgentRole;
  to: QuestionTarget;
  text: string;
  answer?: string;
  answeredAt?: string;
  askedAt: string;
}

export interface Spec {
  title: string;
  goals: string[];
  acceptanceCriteria: string[];
  implementationPlan: string[];
  risks: string[];
}

export interface AcceptanceVerdict {
  passed: string[];
  failed: string[];
  followUps: string[];
}

export interface AgentSession {
  adapter: string;
  sessionId?: string;
}

export interface Turn {
  id: string;
  at: string;
  round: number;
  role: AgentRole;
  kind: string;
  prompt: string;
  output: string;
  parsed?: unknown;
  sessionId?: string;
  exitCode?: number | null;
}

export interface FeatureJob {
  state: "idle" | "running";
  startedAt?: string;
  finishedAt?: string;
}

export interface Feature {
  id: string;
  title: string;
  request: string;
  status: FeatureStatus;
  createdAt: string;
  updatedAt: string;
  round: number;
  maxRounds: number;
  workspace: string;
  projectId?: string;
  analyst: AgentSession;
  implementer: AgentSession;
  spec?: Spec;
  verdict?: AcceptanceVerdict;
  lastSummary?: string;
  questions: Question[];
  turns: Turn[];
  error?: string;
  job?: FeatureJob;
}

export interface WorkspaceSnapshot {
  status: string;
  diff: string;
  truncated: boolean;
}

export interface AnalystTurn {
  kind: AnalystKind;
  status: AnalystStatus;
  summary: string;
  title: string;
  goals: string[];
  acceptance_criteria: string[];
  implementation_plan: string[];
  risks: string[];
  questions: Array<{ id: string; to: "implementer" | "human"; text: string }>;
  follow_ups: string[];
  passed_criteria: string[];
  failed_criteria: string[];
}

export interface ImplementerTurn {
  status: ImplementerStatus;
  summary: string;
  questions: Array<{ id: string; to: "analyst" | "human"; text: string }>;
  files_changed: string[];
}

export interface AgentRunResult {
  text: string;
  sessionId?: string;
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

export interface AgentRequest {
  workspace: string;
  prompt: string;
  sessionId?: string;
  artifactDir: string;
  timeoutMs: number;
}

export interface AgentAdapter {
  readonly id: string;
  readonly role: "analyst" | "implementer";
  run(request: AgentRequest): Promise<AgentRunResult>;
}

export interface HumanPrompter {
  available(): boolean;
  ask(questions: Question[]): Promise<Record<string, string>>;
}

export interface OrchestratorHooks {
  onLog?: (message: string) => void;
}
