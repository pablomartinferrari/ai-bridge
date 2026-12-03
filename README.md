# ai-bridge

A local orchestrator with two ways to drive it:

1. **Codex CLI mode** — `codex exec` (ChatGPT analyst) and GitHub Copilot CLI (implementer) on this machine.
2. **ChatGPT connector mode** — ChatGPT on chatgpt.com / the desktop app is the analyst, via a custom MCP connector. Copilot CLI on this machine (Windows-friendly) implements in the background.

Both reuse the same `.ai-bridge/` persistence, Q&A protocol, and Copilot adapter. There is no OpenAI API key and no Copilot API token beyond what the vendor CLIs already store after `copilot login` (and `codex login` for Codex mode).

```
ChatGPT (chatgpt.com)  --HTTPS tunnel-->  ai-bridge serve (this PC)
                                            |  read-only inspect (allowlisted folders)
                                            |  start_feature / answer / follow-up
                                            v
                                      Copilot CLI  --edits-->  C:\dev\packfiles
```

Adapters are pluggable. Codex and Copilot ship today; a Cursor implementer stub is in the tree for later.

How the three layers fit together (ChatGPT → tunnel → local server + Copilot), the feature workflow, and what is **not** shared: **[ARCHITECTURE.md](ARCHITECTURE.md)**.

## Commands

| Command | What it does |
| --- | --- |
| `ai-bridge doctor` | Check that `codex`, `copilot`, and `git` are installed / signed in |
| `ai-bridge serve` | Run the ChatGPT MCP connector on this machine |
| `ai-bridge config init` | Write `~/.ai-bridge/config.json` with a generated token |
| `ai-bridge config add-project <id> <path>` | Allowlist a folder ChatGPT may see |
| `ai-bridge config show` | Print resolved config (token redacted) |
| `ai-bridge run "<feature>"` | Codex CLI analyst + Copilot implementer loop |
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

### 2. Install and sign in to Copilot CLI (implementer)

Needed for **both** modes.

- Docs: [Run Copilot CLI programmatically](https://docs.github.com/en/copilot/how-tos/copilot-cli/automate-copilot-cli/run-cli-programmatically) and the [CLI command reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference)

```powershell
npm install -g @github/copilot
copilot login
# or:
gh auth token | copilot login --with-token
copilot --version
```

### 3. Codex CLI (analyst) — only for `ai-bridge run`

Skip this section if you will only drive work from chatgpt.com.

Codex is the ChatGPT coding agent. Non-interactive runs use `codex exec`.

- Docs: [Codex CLI reference](https://learn.chatgpt.com/docs/cli/reference.md) and [non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode)

```bash
codex login                 # ChatGPT account in the browser
# or, on a machine without a browser:
codex login --device-auth
codex login status          # exit 0 when signed in
```

`codex mcp-server` has been removed upstream. Codex mode uses `codex exec` and `codex exec resume <SESSION_ID>`.

### 4. Sanity check

From any git repo:

```bash
ai-bridge doctor
```

---

## ChatGPT custom connector (`ai-bridge serve`)

ChatGPT itself is the analyst. Copilot CLI stays on your machine and does the edits. Layers, sequence, and privacy boundaries: [ARCHITECTURE.md](ARCHITECTURE.md). Tools return immediately; Copilot runs as a background job and ChatGPT polls `get_feature_status`.

Verified against current OpenAI docs for custom MCP servers (Developer mode / Apps SDK):

- **Transport:** Streamable HTTP (recommended URL `https://<tunnel>/mcp`). ChatGPT still lists SSE; `/sse` is an alias of the same handler.
- **Auth:** ChatGPT’s connector UI is **OAuth**, **none**, or **mixed**. It has no “paste an API key” field. This server **requires** a bearer token on `/mcp`. Use **OAuth** in the ChatGPT UI. Discovery documents (`/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-authorization-server`) are public. The authorize page asks you to paste `AI_BRIDGE_TOKEN`; PKCE S256 + dynamic client registration issue a short-lived `at_*` access token. ChatGPT then sends `Authorization: Bearer …`.
- **Write tools** (`start_feature`, `answer_question`, `send_followup`, `approve_feature`) are annotated `readOnlyHint: false`. Read tools are `readOnlyHint: true` so ChatGPT’s confirmation UI treats them as safe.
- ChatGPT cannot reach `127.0.0.1`. Expose HTTPS with Cloudflare Tunnel or ngrok.

### Windows (PowerShell)

Example repo: `C:\dev\packfiles`. Config lives in `%USERPROFILE%\.ai-bridge\config.json`.

```powershell
# From the ai-bridge checkout
npm install
npm run build
npm link

# Allowlist the repo ChatGPT may inspect / Copilot may edit
ai-bridge config init --project packfiles=C:\dev\packfiles
# or later:
ai-bridge config add-project packfiles C:\dev\packfiles

# Sign in Copilot once
copilot login

# Start the MCP server on 127.0.0.1:8742 and a public HTTPS tunnel
ai-bridge serve --tunnel cloudflare
# or:
ai-bridge serve --tunnel ngrok
```

Leave that window open. The process prints:

- `Public MCP URL:` — paste this into ChatGPT (`…/mcp`)
- On first run, a generated token (also saved in the config file)

Equivalent without `config init`:

```powershell
ai-bridge serve --project packfiles=C:\dev\packfiles --tunnel cloudflare
```

Bind / token / URL overrides:

```powershell
$env:AI_BRIDGE_TOKEN = "a-long-random-secret"
ai-bridge serve --port 8742 --public-url https://your-host.example/ --allowed-host your-host.example
```

`serve` binds **127.0.0.1** by default. Do not put this on the public internet without a tunnel that you control and the bearer/OAuth gate.

### Tunnel options

**Cloudflare quick tunnel** (no account for a temporary URL):

```powershell
winget install Cloudflare.cloudflared
# then:
ai-bridge serve --tunnel cloudflare
# or manually:
cloudflared tunnel --url http://127.0.0.1:8742
```

Copy the `https://*.trycloudflare.com` URL, append `/mcp`. Restarting cloudflared changes the hostname; update the ChatGPT connector (or pass `--allowed-host` / `--public-url`).

**ngrok:**

```powershell
winget install Ngrok.Ngrok
ngrok config add-authtoken <your-token>
ai-bridge serve --tunnel ngrok
# or manually:
ngrok http 8742
```

If you start the tunnel yourself, tell the server the public hostname so Host-header checks and OAuth issuer URLs match:

```powershell
ai-bridge serve --public-url https://abc123.ngrok-free.app --allowed-host abc123.ngrok-free.app
```

### Add the connector in ChatGPT

1. **Enable Developer mode**
   - Individual (Plus/Pro): Settings → Apps → Advanced settings → Developer mode.
   - Workspace: an admin may need Settings → Permissions & Roles → Connected Data → allow custom MCP connectors.
2. **Create the connector**
   - Settings → Apps → Create (custom MCP server / plugin).
   - Name: `ai-bridge`. Description: `Local Copilot implementer. Inspect allowlisted folders, hand a spec to Copilot, poll status, answer questions, review diffs.`
   - Server URL: the `Public MCP URL` from `ai-bridge serve` (must be `https://…/mcp`).
   - Connection: **Streamable HTTP**.
   - Authentication: **OAuth** (not “No authentication”). Leave client id/secret empty — ChatGPT discovers the authorization server from `/.well-known/oauth-protected-resource/mcp` and uses PKCE. Dynamic client registration is at `/oauth/register`.
3. Confirm the risk warning and create the plugin. **Install** it if ChatGPT asks.
4. When ChatGPT opens the authorize page, paste `AI_BRIDGE_TOKEN` from `%USERPROFILE%\.ai-bridge\config.json` (`token` field) or from the `serve` output.
5. In a new chat, enable the `ai-bridge` app/plugin. On Plus/Pro, write tools may require a Business/Enterprise plan; Developer mode still allows read tools.

Do not pick “No authentication”. `/mcp` always returns 401 without a bearer token.

### Example chat walkthrough

You: *Using ai-bridge, analyze adding a GET /health endpoint to packfiles that returns `{ ok: true }` with a unit test.*

What ChatGPT should do (you can nudge it if it skips a step):

1. `list_projects` → sees `packfiles`.
2. `get_project_overview` / `search_code` / `read_file` (read-only, cannot leave `C:\dev\packfiles`).
3. Write a spec, then `start_feature` with testable `acceptance_criteria`. Copilot starts in the background; the tool returns a `feature_id` immediately.
4. Poll `get_feature_status` until `job` is `idle`.
5. If Copilot asked something: `get_pending_questions` → `answer_question`. Copilot resumes in the background.
6. `get_diff` to review. If changes are needed: `send_followup`. If the criteria are met: `approve_feature`.

You stay on chatgpt.com. Copilot never gets a free-form shell from ChatGPT — only the bridge starts `copilot --prompt …` in the allowlisted folder.

### Tools ChatGPT gets

| Tool | Access | Purpose |
| --- | --- | --- |
| `list_projects` | read | Allowlisted folders from config |
| `get_project_overview` | read | Top-level layout + README excerpt |
| `read_file` | read | Relative path only; traversal rejected |
| `search_code` | read | In-process substring search (no shell) |
| `list_features` | read | Features across allowlisted projects |
| `start_feature` | write | Persist spec under `.ai-bridge/` and start Copilot |
| `get_feature_status` | read | Status, summary, pending questions |
| `get_pending_questions` | read | Open Copilot / human questions |
| `answer_question` | write | Save an answer and resume Copilot |
| `send_followup` | write | Review follow-ups, resume Copilot |
| `get_diff` | read | `git status` + `git diff HEAD` |
| `approve_feature` | write | Mark the feature approved |

Every tool call is appended to `~/.ai-bridge/logs/mcp.jsonl` (tokens redacted).

### Security

- Bearer auth is required on `/mcp` and `/sse`. Discovery and `/health` are public.
- Folder allowlist is the only filesystem ChatGPT can see. Absolute paths, `..`, drive letters, UNC, null bytes, and symlinks that hop out are rejected.
- No generic `run_command` tool. Copilot is the only process that may edit, and only inside the chosen project.
- Bind 127.0.0.1. The tunnel is the only public surface; keep `AI_BRIDGE_TOKEN` private.

Config shape (`%USERPROFILE%\.ai-bridge\config.json` or `~/.ai-bridge/config.json`):

```json
{
  "token": "hex-or-long-random-string",
  "host": "127.0.0.1",
  "port": 8742,
  "projects": [
    { "id": "packfiles", "path": "C:\\dev\\packfiles" }
  ]
}
```

---

## Codex CLI mode (`ai-bridge run`)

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
| `AI_BRIDGE_TOKEN` | (generated into config) |
| `AI_BRIDGE_CONFIG` | `~/.ai-bridge/config.json` |
| `AI_BRIDGE_HOST` | `127.0.0.1` |
| `AI_BRIDGE_PORT` | `8742` |
| `AI_BRIDGE_PUBLIC_URL` | (none) |
| `AI_BRIDGE_ALLOWED_HOSTS` | localhost, 127.0.0.1, tunnel host |

## Example walkthrough (Codex CLI)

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

**Analyst (Codex CLI).** Each turn is `codex exec --json --output-schema <schema> --output-last-message <file> --sandbox read-only --ask-for-approval never`. The schema requires a JSON object with `kind`, `status`, spec fields, `questions`, and review verdicts. The first JSONL event is `thread.started` (`thread_id`); later turns call `codex exec resume <thread_id>`.

**Analyst (ChatGPT MCP).** ChatGPT never runs `codex`. It reads the repo through allowlisted tools, then `start_feature` stores the spec and kicks Copilot. Later answers and follow-ups are the same persistence + Copilot adapter.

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

**Human.** Questions with `"to": "human"` pause the Codex CLI loop unless stdin is a TTY (or you pass answers via `ai-bridge answer`). In ChatGPT mode, those questions show up on `get_pending_questions` for you to answer in the chat.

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

ChatGPT mode also keeps a global index at `~/.ai-bridge/feature-index.json` so `get_feature_status` can find a feature across allowlisted projects, plus `~/.ai-bridge/logs/mcp.jsonl`.

`.ai-bridge/` is gitignored in this repo. Keep it, commit selected transcripts, or delete it — the next `run` / `start_feature` starts a new feature. Resume only needs `feature.json`.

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
3. Optionally add a `.cursor/mcp.json` later if you also want MCP tools inside Cursor Chat — that is a separate surface from this CLI loop and from the ChatGPT connector.

Today:

```bash
ai-bridge run "…" --implementer cursor   # throws until the stub is filled in
```

## Project layout

```
ARCHITECTURE.md         system map (layers, workflow, mermaid)
README.md               setup and commands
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
  mcp/                  ChatGPT Streamable HTTP connector
tests/                  vitest, ProcessRunner / Copilot mocked
```

## License

MIT
