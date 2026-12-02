/**
 * JSON Schema passed to `codex exec --output-schema`.
 * Structured so Codex's final message is a stable analyst turn.
 */
export const analystTurnSchema = {
  $schema: "https://json-schema.org/draft/07/schema#",
  title: "AnalystTurn",
  type: "object",
  additionalProperties: false,
  required: [
    "kind",
    "status",
    "summary",
    "title",
    "goals",
    "acceptance_criteria",
    "implementation_plan",
    "risks",
    "questions",
    "follow_ups",
    "passed_criteria",
    "failed_criteria",
  ],
  properties: {
    kind: {
      type: "string",
      enum: ["analysis", "clarification", "review"],
    },
    status: {
      type: "string",
      enum: [
        "need_answers",
        "ready_to_implement",
        "changes_requested",
        "approved",
      ],
    },
    summary: { type: "string" },
    title: { type: "string" },
    goals: { type: "array", items: { type: "string" } },
    acceptance_criteria: { type: "array", items: { type: "string" } },
    implementation_plan: { type: "array", items: { type: "string" } },
    risks: { type: "array", items: { type: "string" } },
    questions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "to", "text"],
        properties: {
          id: { type: "string" },
          to: { type: "string", enum: ["implementer", "human"] },
          text: { type: "string" },
        },
      },
    },
    follow_ups: { type: "array", items: { type: "string" } },
    passed_criteria: { type: "array", items: { type: "string" } },
    failed_criteria: { type: "array", items: { type: "string" } },
  },
} as const;

export const ANALYST_SCHEMA_FILENAME = "analyst-turn.schema.json";
