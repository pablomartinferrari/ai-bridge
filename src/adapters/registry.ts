import type { ProcessRunner } from "../process.js";
import type { AgentAdapter } from "../types.js";
import { CodexAdapter } from "./codex.js";
import { CopilotAdapter } from "./copilot.js";
import { CursorAdapter } from "./cursor.js";

export interface AdapterConfig {
  runner: ProcessRunner;
  analyst?: string;
  implementer?: string;
  codexBin?: string;
  copilotBin?: string;
  codexModel?: string;
  copilotModel?: string;
  copilotAllowAllTools?: boolean;
  copilotAllowTools?: string[];
  copilotExtraArgs?: string[];
}

export function createAdapters(config: AdapterConfig): {
  analyst: AgentAdapter;
  implementer: AgentAdapter;
} {
  return {
    analyst: createAnalyst(config),
    implementer: createImplementer(config),
  };
}

export function createAnalyst(config: AdapterConfig): AgentAdapter {
  const id = (config.analyst ?? "codex").toLowerCase();
  if (id === "codex") {
    return new CodexAdapter({
      bin: config.codexBin ?? "codex",
      runner: config.runner,
      model: config.codexModel,
    });
  }
  throw new Error(`Unknown analyst adapter "${id}". Built-in: codex`);
}

export function createImplementer(config: AdapterConfig): AgentAdapter {
  const id = (config.implementer ?? "copilot").toLowerCase();
  if (id === "copilot") {
    return new CopilotAdapter({
      bin: config.copilotBin ?? "copilot",
      runner: config.runner,
      allowAllTools: config.copilotAllowAllTools,
      allowTools: config.copilotAllowTools,
      model: config.copilotModel,
      extraArgs: config.copilotExtraArgs,
    });
  }
  if (id === "cursor") {
    return new CursorAdapter();
  }
  throw new Error(`Unknown implementer adapter "${id}". Built-in: copilot, cursor (stub)`);
}
