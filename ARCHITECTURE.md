# Architecture

This is the one-page map of ai-bridge: who talks to whom, what stays on your PC, and how a feature moves from ChatGPT’s spec to Copilot’s diff.

Setup steps live in [README.md](README.md). This file is the system, not the installer.

## Three layers

ChatGPT connector mode (`ai-bridge serve`) is three layers. Nothing is deployed to a cloud app host. Copilot CLI runs on the same machine as the server.

```mermaid
flowchart TB
  subgraph analyst [Layer A — Analyst]
    ChatGPT["ChatGPT<br/>chatgpt.com / desktop app"]
  end

  subgraph transport [Layer B — Transport]
    Tunnel["Cloudflare Tunnel or ngrok<br/>public HTTPS URL"]
    Auth["OAuth 2.1 + PKCE / bearer token<br/>required on /mcp"]
  end

  subgraph local [Layer C — Local PC, no deploy]
    Serve["ai-bridge serve<br/>127.0.0.1:8742"]
    Allow["Folder allowlist<br/>config.json projects"]
    Store[".ai-bridge/features/id/<br/>feature.json spec.json transcript.md"]
    Copilot["Copilot CLI background job<br/>copilot --prompt in the project folder"]
  end

  ChatGPT -->|"custom MCP connector<br/>Streamable HTTP /mcp"| Tunnel
  Tunnel --> Auth
  Auth --> Serve
  Serve --> Allow
  Serve --> Store
  Serve -->|"start_feature / answer / follow-up"| Copilot
  Copilot -->|"edits + ai-bridge JSON fence"| Store
```

### A. ChatGPT as analyst

ChatGPT in the browser or desktop app is the architect. Developer mode registers a **custom MCP connector** pointed at your public `/mcp` URL. ChatGPT calls tools; it does not run `codex` and it does not get a shell.

Read tools inspect allowlisted folders. Write tools hand a spec to Copilot, answer questions, send follow-ups, or mark the feature approved. Tool calls return quickly; Copilot is a background job, so ChatGPT polls `get_feature_status`.

### B. Transport (tunnel + auth)

ChatGPT cannot reach `127.0.0.1`. A tunnel gives the local server a public HTTPS URL:

- `ai-bridge serve --tunnel cloudflare` or `--tunnel ngrok` starts a **quick** tunnel (`*.trycloudflare.com` / ngrok hostname).
- A **named** Cloudflare tunnel or reserved ngrok domain is started by you; pass `--public-url` and `--allowed-host` so Host-header checks and OAuth issuer URLs match.

Auth on `/mcp` (and `/sse`) is required. ChatGPT’s connector UI has no “paste an API key” field, so the server publishes OAuth discovery (`/.well-known/oauth-protected-resource/mcp`, `/.well-known/oauth-authorization-server`), PKCE S256, and dynamic client registration. You paste `AI_BRIDGE_TOKEN` on the authorize page; ChatGPT then sends `Authorization: Bearer`. Discovery and `/health` stay unauthenticated.

The process binds **127.0.0.1** (default port **8742**). The tunnel is the only public surface.

### C. Local server (your PC)

`ai-bridge serve` is a Node process on the machine that has the code. It:

- Enforces the **folder allowlist** from `~/.ai-bridge/config.json` / `%USERPROFILE%\.ai-bridge\config.json` (or `--project id=path`). Read/search reject `..`, absolute paths, drive letters, UNC, null bytes, and symlinks that hop out. There is no generic `run_command` tool.
- Persists each feature under the **project** folder: `{project}/.ai-bridge/features/<id>/` (`feature.json`, `spec.json`, `transcript.md`). A global index at `~/.ai-bridge/feature-index.json` maps `feature_id` → project. Tool calls are logged to `~/.ai-bridge/logs/mcp.jsonl`.
- Starts **Copilot CLI** in that project (`copilot --prompt … --no-ask-user --allow-tool=write --allow-tool=shell`, session resume on later turns). Jobs are in-process; tools return immediately with `job: running`.

The PC must stay on and `serve` must keep running. If the process or the quick tunnel dies, ChatGPT cannot call tools until you start them again.

### Alternate: Codex CLI mode

`ai-bridge run` never opens a ChatGPT connector. On this machine, **Codex CLI** (`codex exec`) is the analyst and **Copilot CLI** is still the implementer. Same `.ai-bridge/` files, same Q&A protocol, same Copilot adapter. The loop is synchronous in the CLI: analyze → implement → review until approved, `max_rounds`, or a human pause.

```text
ai-bridge run "…"     Codex exec  +  Copilot CLI   (this PC only)
ai-bridge serve       ChatGPT.com  +  Copilot CLI  (ChatGPT reaches this PC via tunnel)
```

## End-to-end workflow

```mermaid
sequenceDiagram
  actor You
  participant ChatGPT as ChatGPT analyst
  participant Tunnel as HTTPS tunnel
  participant Bridge as ai-bridge serve
  participant Copilot as Copilot CLI
  participant Disk as project/.ai-bridge

  You->>ChatGPT: Analyze adding X to packfiles
  ChatGPT->>Tunnel: list_projects / overview / search / read_file
  Tunnel->>Bridge: Bearer /mcp
  Bridge-->>ChatGPT: allowlisted files only

  ChatGPT->>Bridge: start_feature spec + acceptance_criteria
  Bridge->>Disk: save feature.json
  Bridge->>Copilot: kick background job
  Bridge-->>ChatGPT: feature_id, job running

  loop Poll until job idle
    ChatGPT->>Bridge: get_feature_status
  end

  alt Copilot asked the analyst
    ChatGPT->>Bridge: get_pending_questions
    ChatGPT->>Bridge: answer_question
    Bridge->>Copilot: resume session
  else Copilot asked a human
    Bridge-->>ChatGPT: status awaiting_human
    You->>ChatGPT: answer in the chat
    ChatGPT->>Bridge: answer_question
    Bridge->>Copilot: resume session
  end

  ChatGPT->>Bridge: get_diff
  Bridge->>Disk: git status + git diff HEAD
  alt Changes needed
    ChatGPT->>Bridge: send_followup
    Bridge->>Copilot: implement follow-ups
  else Criteria met
    ChatGPT->>Bridge: approve_feature
    Bridge->>Disk: status approved
  end
```

1. **Analyze.** ChatGPT uses `list_projects`, `get_project_overview`, `search_code`, `read_file` (read-only, allowlisted).
2. **Start.** `start_feature(project, title, acceptance_criteria, …)` writes the spec and starts Copilot in the background. Returns `feature_id` immediately.
3. **Implement.** Copilot edits the project folder and ends with an `ai-bridge` JSON fence (`done` / `need_answers` / `in_progress`). The bridge applies that turn: status becomes `reviewing`, `clarifying`, `implementing`, or `awaiting_human`.
4. **Questions.** Poll `get_feature_status` / `get_pending_questions`. `answer_question` saves the answer and resumes Copilot. Analyst-targeted questions are the usual ChatGPT path; **human**-targeted questions set `awaiting_human` until someone answers (in ChatGPT via the same tool, or in Codex mode via `ai-bridge answer`).
5. **Review.** `get_diff` is `git status` + `git diff HEAD` in the project. `send_followup` queues instructions and kicks Copilot again. `approve_feature` only updates `.ai-bridge` state; it does not revert code.

**Awaiting-human pause.** If Copilot (or, in Codex mode, Codex) emits a question with `"to": "human"`, the feature status is `awaiting_human` and Copilot is not restarted until that question has an answer. In `ai-bridge run`, the CLI stops unless stdin is a TTY (or you pass `--no-interactive` and answer later). Resume with `ai-bridge answer <id> <qid> "…" --continue` or `ai-bridge resume <id>` after answering.

## What is not shared

| Surface | Who can see it |
| --- | --- |
| ChatGPT chat transcript (the conversation on chatgpt.com) | You and OpenAI. **Not** Cursor, **not** Copilot, **not** this repo. |
| MCP tool arguments and results | Written under `{project}/.ai-bridge/features/<id>/` and `~/.ai-bridge/logs/mcp.jsonl`. That is the only ChatGPT content Copilot ever sees (via the prompt the bridge builds from spec, Q&A, and follow-ups). |
| Copilot’s edits | Local git working tree of the allowlisted project. |
| Cursor Chat / Cursor Cloud | **Not** on this path. `src/adapters/cursor.ts` is a **stub**; `--implementer cursor` throws. Cursor does not read ChatGPT threads. |

Implications:

- The PC must be **on**, logged in to Copilot CLI, and running `ai-bridge serve`. Sleep, shutdown, or killing the process drops the connector.
- **Quick tunnels change hostname on every restart.** Update the ChatGPT connector URL (and `--public-url` / `--allowed-host`) after each `serve --tunnel …` restart. A **named** Cloudflare tunnel or reserved ngrok domain keeps the HTTPS URL stable; point `--public-url` at it once.
- ChatGPT never receives arbitrary shell access. Copilot is the only process that may edit, and only inside the chosen allowlisted folder.
