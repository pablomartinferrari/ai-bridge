import type { AnalystTurn, ImplementerTurn } from "./types.js";

const FENCE_RE =
  /```(?:ai-bridge|json|javascript|js)?\s*\n([\s\S]*?)```/gi;

export function extractJsonObject(text: string): unknown | undefined {
  const fences = [...text.matchAll(FENCE_RE)];
  for (const match of fences.reverse()) {
    const parsed = tryParseJson(match[1] ?? "");
    if (isRecord(parsed)) return parsed;
  }

  const trimmed = text.trim();
  const direct = tryParseJson(trimmed);
  if (isRecord(direct)) return direct;

  const start = text.lastIndexOf("{");
  if (start === -1) return undefined;
  for (let end = text.length; end > start; end -= 1) {
    if (text[end - 1] !== "}") continue;
    const parsed = tryParseJson(text.slice(start, end));
    if (isRecord(parsed)) return parsed;
  }
  return undefined;
}

export function tryParseJson(text: string): unknown | undefined {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function asEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

export function parseAnalystTurn(input: unknown): AnalystTurn {
  const record = isRecord(input) ? input : {};
  const questions = Array.isArray(record.questions)
    ? record.questions
        .filter(isRecord)
        .map((q, index) => ({
          id: asString(q.id, `q-${index + 1}`),
          to: asEnum(q.to, ["implementer", "human"] as const, "human"),
          text: asString(q.text),
        }))
        .filter((q) => q.text.trim().length > 0)
    : [];

  return {
    kind: asEnum(record.kind, ["analysis", "clarification", "review"] as const, "analysis"),
    status: asEnum(
      record.status,
      ["need_answers", "ready_to_implement", "changes_requested", "approved"] as const,
      questions.length > 0 ? "need_answers" : "ready_to_implement",
    ),
    summary: asString(record.summary),
    title: asString(record.title),
    goals: asStringArray(record.goals),
    acceptance_criteria: asStringArray(record.acceptance_criteria),
    implementation_plan: asStringArray(record.implementation_plan),
    risks: asStringArray(record.risks),
    questions,
    follow_ups: asStringArray(record.follow_ups),
    passed_criteria: asStringArray(record.passed_criteria),
    failed_criteria: asStringArray(record.failed_criteria),
  };
}

export function parseImplementerTurn(text: string): ImplementerTurn {
  const extracted = extractJsonObject(text);
  const record = isRecord(extracted) ? extracted : {};
  const questions = Array.isArray(record.questions)
    ? record.questions
        .filter(isRecord)
        .map((q, index) => ({
          id: asString(q.id, `q-${index + 1}`),
          to: asEnum(q.to, ["analyst", "human"] as const, "analyst"),
          text: asString(q.text),
        }))
        .filter((q) => q.text.trim().length > 0)
    : [];

  const hasStatus = typeof record.status === "string";
  return {
    status: asEnum(
      record.status,
      ["need_answers", "in_progress", "done"] as const,
      questions.length > 0 ? "need_answers" : hasStatus ? "in_progress" : "done",
    ),
    summary: asString(record.summary, hasStatus ? "" : text.trim()),
    questions,
    files_changed: asStringArray(record.files_changed),
  };
}

export function renderImplementerProtocolHint(): string {
  return [
    "When you finish this turn, end with an `ai-bridge` fenced JSON block (and no other trailing commentary after it):",
    "",
    "```ai-bridge",
    "{",
    '  "status": "done | need_answers | in_progress",',
    '  "summary": "what you did or why you are blocked",',
    '  "questions": [{"id": "q-1", "to": "analyst | human", "text": "..."}],',
    '  "files_changed": ["path/to/file"]',
    "}",
    "```",
    "",
    "Use status=done when the spec is implemented (or you finished the requested follow-ups).",
    "Use status=need_answers when you must ask the analyst or a human before continuing. Do not use Copilot's ask_user tool; put questions in this JSON.",
    "Use status=in_progress only if you made partial progress and need another implementer turn without a review yet.",
  ].join("\n");
}

export function parseCodexJsonl(stdout: string): {
  threadId?: string;
  lastMessage?: string;
  error?: string;
} {
  let threadId: string | undefined;
  let lastMessage: string | undefined;
  let error: string | undefined;

  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    const event = tryParseJson(trimmed);
    if (!isRecord(event)) continue;
    const type = asString(event.type);
    if (type === "thread.started") {
      threadId = asString(event.thread_id) || threadId;
    } else if (type === "error") {
      error = asString(event.message) || JSON.stringify(event);
    } else if (type === "turn.failed") {
      const nested = isRecord(event.error) ? event.error : event;
      error = asString(nested.message) || JSON.stringify(event);
    } else if (type === "item.completed" && isRecord(event.item)) {
      const itemType = asString(event.item.type);
      if (itemType === "agent_message" || itemType === "assistant_message") {
        lastMessage = asString(event.item.text) || lastMessage;
      }
    }
  }

  return { threadId, lastMessage, error };
}

export function extractResumeId(text: string): string | undefined {
  const match =
    text.match(/--resume(?:=|\s+)([0-9a-fA-F-]{8,})/) ??
    text.match(/session(?: id)?:\s*([0-9a-fA-F-]{8,})/i);
  return match?.[1];
}
