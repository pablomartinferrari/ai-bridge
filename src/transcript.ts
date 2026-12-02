import type { Feature, Question, Spec, Turn } from "./types.js";

export function renderTranscript(feature: Feature): string {
  const lines: string[] = [
    `# ${feature.spec?.title ?? feature.title}`,
    "",
    `- **ID:** \`${feature.id}\``,
    `- **Status:** ${feature.status}`,
    `- **Round:** ${feature.round} / ${feature.maxRounds}`,
    `- **Created:** ${feature.createdAt}`,
    `- **Updated:** ${feature.updatedAt}`,
    `- **Analyst:** ${feature.analyst.adapter}${feature.analyst.sessionId ? ` (\`${feature.analyst.sessionId}\`)` : ""}`,
    `- **Implementer:** ${feature.implementer.adapter}${feature.implementer.sessionId ? ` (\`${feature.implementer.sessionId}\`)` : ""}`,
    "",
    "## Feature request",
    "",
    feature.request,
    "",
  ];

  if (feature.spec) {
    lines.push("## Spec", "", renderSpec(feature.spec), "");
  }

  if (feature.verdict) {
    lines.push(
      "## Latest review verdict",
      "",
      feature.verdict.passed.length
        ? `**Passed:**\n${bullets(feature.verdict.passed)}`
        : "**Passed:** none",
      "",
      feature.verdict.failed.length
        ? `**Failed:**\n${bullets(feature.verdict.failed)}`
        : "**Failed:** none",
      "",
    );
    if (feature.verdict.followUps.length) {
      lines.push("**Follow-ups:**", bullets(feature.verdict.followUps), "");
    }
  }

  lines.push("## Questions", "");
  if (feature.questions.length === 0) {
    lines.push("_None yet._", "");
  } else {
    for (const question of feature.questions) {
      lines.push(renderQuestion(question), "");
    }
  }

  lines.push("## Dialogue", "");
  if (feature.turns.length === 0) {
    lines.push("_No turns yet._", "");
  } else {
    for (const turn of feature.turns) {
      lines.push(renderTurn(turn), "");
    }
  }

  if (feature.error) {
    lines.push("## Error", "", "```", feature.error, "```", "");
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

function renderSpec(spec: Spec): string {
  return [
    `### ${spec.title}`,
    "",
    "**Goals**",
    bullets(spec.goals),
    "",
    "**Acceptance criteria**",
    bullets(spec.acceptanceCriteria),
    "",
    "**Implementation plan**",
    bullets(spec.implementationPlan),
    "",
    "**Risks**",
    bullets(spec.risks),
  ].join("\n");
}

function renderQuestion(question: Question): string {
  const answer = question.answer
    ? `**Answer (${question.answeredAt ?? "answered"}):** ${question.answer}`
    : "_Unanswered_";
  return [
    `### ${question.id}`,
    "",
    `- **From:** ${question.from} → **to:** ${question.to}`,
    `- **Asked:** ${question.askedAt}`,
    "",
    question.text,
    "",
    answer,
  ].join("\n");
}

function renderTurn(turn: Turn): string {
  const parsed = turn.parsed
    ? ["", "Parsed:", "", "```json", JSON.stringify(turn.parsed, null, 2), "```"].join("\n")
    : "";
  return [
    `### Round ${turn.round} — ${turn.role} / ${turn.kind}`,
    "",
    `- **At:** ${turn.at}`,
    `- **Turn ID:** \`${turn.id}\``,
    turn.sessionId ? `- **Session:** \`${turn.sessionId}\`` : undefined,
    turn.exitCode != null ? `- **Exit code:** ${turn.exitCode}` : undefined,
    "",
    "<details>",
    "<summary>Prompt</summary>",
    "",
    "```",
    turn.prompt,
    "```",
    "",
    "</details>",
    "",
    "**Output**",
    "",
    "```",
    turn.output,
    "```",
    parsed,
  ]
    .filter((line) => line !== undefined)
    .join("\n");
}

function bullets(items: string[]): string {
  if (items.length === 0) return "- _None_";
  return items.map((item) => `- ${item}`).join("\n");
}
