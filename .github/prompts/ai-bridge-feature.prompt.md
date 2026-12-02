---
description: Run a feature through ai-bridge (Codex analyst + Copilot implementer)
---

You are implementing in a repo that uses **ai-bridge**.

1. If no feature exists yet, tell the user to run:
   `ai-bridge run "<their feature request>"`
   or run it yourself if you can execute shell commands.
2. Read `.ai-bridge/features/<id>/spec.json` and `transcript.md` before writing code.
3. Follow the spec. Do not expand scope.
4. If you are blocked, either:
   - wait for the orchestrator to relay a question, or
   - emit an `ai-bridge` JSON fence with `"status": "need_answers"` and questions (`to`: `analyst` or `human`).
5. When the work matches the acceptance criteria, emit `"status": "done"` and summarize what changed.
6. If Codex requested follow-ups, do only those follow-ups.
