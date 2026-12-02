# ai-bridge

This repository is an orchestrator CLI. ChatGPT (Codex CLI) is the analyst; GitHub Copilot CLI is the implementer. Do not add an OpenAI HTTP client or MCP server unless a human explicitly asks to revive that design.

## Workflow if you are implementing a feature *in a consumer repo* that uses ai-bridge

1. Prefer `ai-bridge run "<request>"` (or resume an existing feature) so Codex writes the spec first.
2. Implement against `.ai-bridge/features/<id>/spec.json` and the acceptance criteria.
3. If the spec is ambiguous, ask the analyst through the orchestrator protocol — do not guess product intent.
4. When you finish a turn, emit an `ai-bridge` JSON fence (`status`, `summary`, `questions`, `files_changed`).
5. Do not use Copilot's interactive `ask_user` tool; put questions in that JSON (`to`: `analyst` or `human`).
6. After implementation, let the orchestrator request review. Address `changes_requested` follow-ups instead of expanding scope.

## Workflow if you are changing *this* repository

- Keep adapters pluggable (`src/adapters/`, `AgentAdapter`).
- Spawn vendor CLIs only through `ProcessRunner` so tests can mock processes.
- Verify Codex/Copilot flags against current vendor docs before changing argv.
- Persist features as JSON + Markdown under `.ai-bridge/features/<id>/`.
- Unit tests must not call the real `codex` or `copilot` binaries.
