# ai-bridge

A local orchestrator that lets **ChatGPT** (via the OpenAI Codex CLI) act as feature analyst / architect while **GitHub Copilot CLI** implements, with a persisted back-and-forth until the spec is approved.

Both sides use your existing subscriptions. There is no OpenAI API key and no Copilot API token beyond what the vendor CLIs already store after `codex login` and `copilot login`.

```
feature request
    → Codex writes a structured spec + open questions
    → you answer anything only a human can answer
    → Copilot implements in the target repo
    → either side can ask the other; the orchestrator relays Q&A
    → Copilot reports done
    → Codex reviews the git diff against acceptance criteria
    → approve, or send follow-ups, until approved or --max-rounds
```

Adapters are pluggable. Codex and Copilot ship today; a Cursor implementer stub is in the tree for later.

## Commands

| Command | What it does |
| --- | --- |
| `ai-bridge doctor` | Check that `codex`, `copilot`, and `git` are installed / signed in |
| `ai-bridge run "<feature>"` | Start a new feature loop in the current repo |
| `ai-bridge resume <id>` | Continue a paused or unfinished feature |
| `ai-bridge answer <id> <qid> "<text>"` | Answer a human question |
| `ai-bridge answer <id> <qid> "<text>" --continue` | Answer and immediately resume |
| `ai-bridge list` | List features in `.ai-bridge/features/` |
| `ai-bridge status [id]` | Show status |
| `ai-bridge thread <id>` | Print the Markdown transcript |

## Setup

### 1. Install this CLI

Node 20+ is required.

```bash
npm install
npm run build
npm link          # exposes the `ai-bridge` binary
# or, without linking:
node dist/index.js --help
```

Run the tests (they mock Codex and Copilot; no network, no vendor CLIs):

```bash
npm test
```

### 2. Install and sign in to Codex CLI (analyst)

Codex is the ChatGPT coding agent. Non-interactive runs use `codex exec`.

- Docs: [Codex CLI reference](https://learn.chatgpt.com/docs/cli/reference.md) and [non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode)
- Install from OpenAI’s Codex CLI instructions for your OS, then:

```bash
codex login                 # ChatGPT account in the browser
# or, on a machine without a browser:
codex login --device-auth
codex login status          # exit 0 when signed in
```

`codex mcp-server` has been removed upstream. This tool uses `codex exec` and `codex exec resume <SESSION_ID>` so the analyst thread stays resumable.

### 3. Install and sign in to Copilot CLI (implementer)

- Docs: [Run Copilot CLI programmatically](https://docs.github.com/en/copilot/how-tos/copilot-cli/automate-copilot-cli/run-cli-programmatically) and the [CLI command reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference)

```bash
npm install -g @github/copilot
copilot login
# or:
gh auth token | copilot login --with-token
copilot --version
```

### 4. Sanity check

From any git repo:

```bash
ai-bridge doctor
```

## Usage

From the repository you want Copilot to edit:

```bash
cd /path/to/your/project
ai-bridge run "Add a GET /health endpoint that returns { ok: true }"
```

Progress goes to stderr. When the loop finishes you get an id, status, and path to the transcript.

If Codex or Copilot asks something only you can answer, the process pauses:

```
Status:  awaiting_human
Human questions:
  q-auth [analyst → human] Should /health be public?

Answer with:
  ai-bridge answer health-check-ab12cd34 q-auth "Public" --continue
```

Resume later without answering (for example after a timeout):

```bash
ai-bridge resume health-check-ab12cd34
```

Useful flags:

```bash
ai-bridge run "…" --max-rounds 8
ai-bridge run "…" --no-interactive          # never prompt; always pause for `answer`
ai-bridge run "…" --copilot-allow-all       # pass --allow-all-tools to Copilot
ai-bridge run "…" --copilot-allow-tool write --copilot-allow-tool 'shell(npm:*)'
ai-bridge run "…" --codex-model gpt-5.4 --copilot-model gpt-5.4
ai-bridge run "…" -C /path/to/repo
```

Environment variables (all optional):

| Variable | Default |
| --- | --- |
| `AI_BRIDGE_ANALYST` | `codex` |
| `AI_BRIDGE_IMPLEMENTER` | `copilot` |
| `AI_BRIDGE_CODEX_BIN` | `codex` |
| `AI_BRIDGE_COPILOT_BIN` | `copilot` |
| `AI_BRIDGE_CODEX_MODEL` | (CLI default) |
| `AI_BRIDGE_COPILOT_MODEL` | (CLI default) |
| `AI_BRIDGE_MAX_ROUNDS` | `6` |
| `AI_BRIDGE_TIMEOUT_SECONDS` | `900` |
| `AI_BRIDGE_CWD` | `.` |

## Example walkthrough

Target repo is a small Node HTTP server. You want a health check.

1. Sign in once: `codex login`, `copilot login`.
2. `ai-bridge doctor` prints `ok` for Codex, Copilot, and git.
3. `ai-bridge run "Add GET /health returning JSON { ok: true } with a unit test"`.
4. Codex inspects the repo in a **read-only** sandbox and writes `.ai-bridge/features/<id>/spec.json` with goals, acceptance criteria, plan, and risks.
5. If it asks whether the route must be unauthenticated, answer and `--continue`.
6. Copilot runs `copilot --prompt … --no-ask-user --allow-tool=write --allow-tool=shell` in the repo, implementing the spec. Its session id is stored so later turns use `--resume=<id>`.
7. If Copilot is unsure which test runner to use, it emits an `ai-bridge` JSON block asking the analyst. The orchestrator resumes the same Codex thread with that question.
8. When Copilot reports `done`, the orchestrator captures `git status` + `git diff HEAD` and sends them to Codex for review.
9. Codex either sets `approved` or `changes_requested` with follow-ups. Follow-ups go back to Copilot on the same session.
10. Read the full dialogue at `.ai-bridge/features/<id>/transcript.md`.

## How the protocol works

**Analyst (Codex).** Each turn is `codex exec --json --output-schema <schema> --output-last-message <file> --sandbox read-only --ask-for-approval never`. The schema requires a JSON object with `kind`, `status`, spec fields, `questions`, and review verdicts. The first JSONL event is `thread.started` (`thread_id`); later turns call `codex exec resume <thread_id>`.

**Implementer (Copilot).** Copilot has no `--output-schema`, so the prompt requires a fenced block:

````markdown
```ai-bridge
{
  "status": "done | need_answers | in_progress",
  "summary": "what you did or why you are blocked",
  "questions": [{"id": "q-1", "to": "analyst | human", "text": "…"}],
  "files_changed": ["src/health.ts"]
}
```
````

The orchestrator also accepts a raw JSON object with a `status` field if the fence is missing. `--no-ask-user` stops Copilot from hanging on its interactive `ask_user` tool; questions go through this protocol instead.

**Human.** Questions with `"to": "human"` pause the loop unless stdin is a TTY (or you pass answers via `ai-bridge answer`).

## Persistence

Everything for a feature lives in the target repo:

```
.ai-bridge/
  features/
    <id>/
      feature.json      # source of truth (spec, Q&A, turns, session ids)
      spec.json         # latest structured spec
      transcript.md     # readable dialogue
      tmp/              # Codex schema + last-message files
```

`.ai-bridge/` is gitignored in this repo. Keep it, commit selected transcripts, or delete it — the next `run` starts a new feature. Resume only needs `feature.json`.

## CLI flags this tool actually sends

Verified against current vendor docs (December 2026):

**Codex** (`learn.chatgpt.com` non-interactive / exec reference):

```text
codex exec --json --sandbox read-only --ask-for-approval never \
  --output-schema <file> --output-last-message <file> -C <repo> \
  "<prompt>"

codex exec --json --sandbox read-only --ask-for-approval never \
  --output-schema <file> --output-last-message <file> -C <repo> \
  resume <thread_id> "<prompt>"
```

`-C` / `--sandbox` are passed **before** `resume`, as required.

**Copilot** (GitHub Copilot CLI command / programmatic reference):

```text
copilot --prompt "<prompt>" -C <repo> --no-ask-user --silent \
  --trust-folder <repo> --session-id=<uuid> \
  --allow-tool=write --allow-tool=shell

copilot --prompt "<prompt>" -C <repo> --no-ask-user --silent \
  --trust-folder <repo> --resume=<uuid> \
  --allow-tool=write --allow-tool=shell
```

`--copilot-allow-all` swaps the allow-tool flags for `--allow-all-tools`. Deny / enterprise policy still applies.

## Adding Cursor later

Keep this tool agent-agnostic: implement `AgentAdapter` in `src/adapters/` and register it in `src/adapters/registry.ts`.

`src/adapters/cursor.ts` is a stub. When you want Cursor as the implementer:

1. Wrap Cursor’s non-interactive agent CLI the same way `CopilotAdapter` wraps `copilot` (prompt in, session resume, parse the `ai-bridge` JSON fence).
2. Register it under `--implementer cursor`.
3. Optionally add a `.cursor/mcp.json` later if you also want MCP tools inside Cursor Chat — that is a separate surface from this CLI loop.

Today:

```bash
ai-bridge run "…" --implementer cursor   # throws until the stub is filled in
```

## Project layout

```
src/
  index.ts              CLI entry
  cli.ts                commander commands
  orchestrator.ts       the conversation loop
  protocol.ts           JSON / JSONL parsing
  store.ts              .ai-bridge persistence
  prompts.ts            analyst + implementer prompts
  adapters/codex.ts     Codex exec adapter
  adapters/copilot.ts   Copilot prompt-mode adapter
  adapters/cursor.ts    stub
tests/                  vitest, ProcessRunner mocked
```

## License

MIT
