import type { AgentAdapter, AgentRequest, AgentRunResult } from "../types.js";

/**
 * Placeholder for a future Cursor agent CLI adapter.
 *
 * Cursor can load MCP servers via `.cursor/mcp.json`, but this orchestrator
 * talks to vendor CLIs. When Cursor ships a stable non-interactive agent CLI
 * (for example `agent -p` / `cursor-agent`), implement `run()` the same way
 * as `CopilotAdapter`: spawn the binary, pass a prompt, resume via session id,
 * and require the `ai-bridge` JSON fence in the output.
 */
export class CursorAdapter implements AgentAdapter {
  readonly id = "cursor";
  readonly role = "implementer" as const;

  async run(_request: AgentRequest): Promise<AgentRunResult> {
    throw new Error(
      "The Cursor implementer adapter is not implemented yet. Use --implementer copilot, or extend src/adapters/cursor.ts around Cursor's agent CLI when you want that path.",
    );
  }
}
