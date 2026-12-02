import { renderImplementerProtocolHint } from "./protocol.js";
import type { Feature, Question } from "./types.js";

export function analystSystemPreamble(): string {
  return [
    "You are the feature analyst and architect in an orchestrated pair-programming loop.",
    "The implementer is a separate coding agent (GitHub Copilot CLI). You do NOT implement application code.",
    "You MAY inspect the repository (read files, search, run read-only git commands) so the spec matches this codebase.",
    "Do not create or edit application source files. Do not commit.",
    "Ask the implementer only questions they can answer from the code or by making a technical choice.",
    "Ask a human only when a product, design, or credential decision is required.",
    "Keep question ids short and stable (q-1, q-2, ...).",
    "Your final message MUST match the provided JSON schema. Use empty arrays when a field does not apply.",
  ].join(" ");
}

export function analysisPrompt(feature: Feature): string {
  return [
    analystSystemPreamble(),
    "",
    "Write a structured spec for this feature request.",
    "Set kind=analysis.",
    "If you can proceed, set status=ready_to_implement.",
    "If you need answers first, set status=need_answers and populate questions.",
    "",
    "## Feature request",
    feature.request,
    "",
    "Inspect the repo as needed. Acceptance criteria must be testable.",
  ].join("\n");
}

export function clarificationPrompt(feature: Feature, incoming: Question[]): string {
  return [
    analystSystemPreamble(),
    "",
    "A follow-up turn in the same feature thread.",
    "Set kind=clarification.",
    "Update the spec if new information changes it.",
    "Set status=ready_to_implement when the implementer can continue, or need_answers if you still need input.",
    "",
    currentSpecBlock(feature),
    "",
    "## Incoming questions / answers",
    renderQa(incoming),
    "",
    unansweredHumanBlock(feature),
  ].join("\n");
}

export function reviewPrompt(feature: Feature, diff: string): string {
  return [
    analystSystemPreamble(),
    "",
    "Review the implementer's work against the acceptance criteria.",
    "Set kind=review.",
    "Set status=approved only if every acceptance criterion is met.",
    "Set status=changes_requested if the implementer must continue, and list concrete follow_ups.",
    "Set status=need_answers if you must ask a human before judging.",
    "Fill passed_criteria and failed_criteria with the criterion text.",
    "",
    currentSpecBlock(feature),
    "",
    "## Implementer summary",
    feature.lastSummary ?? "(none)",
    "",
    "## Workspace snapshot",
    diff || "(empty)",
  ].join("\n");
}

export function implementPrompt(feature: Feature): string {
  const openFromAnalyst = openQuestions(feature, "implementer");
  const answered = feature.questions.filter((q) => q.answer && q.to === "implementer");
  const humanAnswers = feature.questions.filter((q) => q.from === "human" || (q.to === "implementer" && q.answer));
  const reviewFollowUps = feature.verdict?.followUps ?? [];

  return [
    "You are the implementer in an orchestrated pair-programming loop.",
    feature.analyst.adapter === "chatgpt"
      ? "The analyst is ChatGPT, talking to you through the ai-bridge MCP connector. Follow the spec. Do not expand scope."
      : "The analyst is ChatGPT via the Codex CLI. Follow the spec. Do not expand scope.",
    "If something is ambiguous, ask the analyst (to=analyst) or a human (to=human) in the JSON block.",
    "Do not ask questions in free-form chat only — always include them in the JSON block.",
    "",
    currentSpecBlock(feature),
    "",
    reviewFollowUps.length
      ? ["## Review follow-ups from the analyst", ...reviewFollowUps.map((item) => `- ${item}`), ""].join("\n")
      : "",
    openFromAnalyst.length
      ? ["## Open questions the analyst asked you", renderQa(openFromAnalyst), ""].join("\n")
      : "",
    answered.length
      ? ["## Previously answered questions", renderQa(answered), ""].join("\n")
      : "",
    humanAnswers.length
      ? ["## Human answers", renderQa(humanAnswers.filter((q) => q.answer)), ""].join("\n")
      : "",
    feature.lastSummary && feature.status === "implementing"
      ? `## Latest analyst note\n${feature.lastSummary}\n`
      : "",
    "## Feature request",
    feature.request,
    "",
    "Implement the spec in this repository. Prefer small, reviewable changes.",
    "When you are done, or if you are blocked on a question, emit the protocol block.",
    "",
    renderImplementerProtocolHint(),
  ]
    .filter((block) => block !== "")
    .join("\n");
}

export function implementerClarifyPrompt(feature: Feature, incoming: Question[]): string {
  return [
    "Continue the same implementation session.",
    "The analyst (or a human) answered your questions. Apply the answers and keep going.",
    "",
    currentSpecBlock(feature),
    "",
    "## Answers to your questions",
    renderQa(incoming),
    "",
    feature.verdict?.followUps?.length
      ? ["## Outstanding follow-ups", ...feature.verdict.followUps.map((item) => `- ${item}`), ""].join("\n")
      : "",
    "Implement remaining work, then emit the protocol block.",
    "",
    renderImplementerProtocolHint(),
  ].join("\n");
}

function currentSpecBlock(feature: Feature): string {
  if (!feature.spec) return "## Spec\n(not yet written)";
  const spec = feature.spec;
  return [
    "## Spec",
    `Title: ${spec.title}`,
    "",
    "Goals:",
    ...spec.goals.map((item) => `- ${item}`),
    "",
    "Acceptance criteria:",
    ...spec.acceptanceCriteria.map((item) => `- ${item}`),
    "",
    "Implementation plan:",
    ...spec.implementationPlan.map((item) => `- ${item}`),
    "",
    "Risks:",
    ...spec.risks.map((item) => `- ${item}`),
  ].join("\n");
}

function unansweredHumanBlock(feature: Feature): string {
  const open = feature.questions.filter((q) => q.to === "human" && !q.answer);
  if (open.length === 0) return "";
  return ["## Still unanswered human questions", renderQa(open)].join("\n");
}

function openQuestions(feature: Feature, to: Question["to"]): Question[] {
  return feature.questions.filter((q) => q.to === to && !q.answer);
}

function renderQa(questions: Question[]): string {
  if (questions.length === 0) return "(none)";
  return questions
    .map((q) => {
      const answer = q.answer ? `\n  Answer: ${q.answer}` : "\n  Answer: (unanswered)";
      return `- ${q.id} [${q.from} → ${q.to}] ${q.text}${answer}`;
    })
    .join("\n");
}
