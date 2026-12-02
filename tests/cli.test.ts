import { describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";
import { formatDoctor, runDoctor } from "../src/doctor.js";
import { ProcessError } from "../src/process.js";
import {
  analysisTurn,
  copilotDone,
  fail,
  gitPassthrough,
  ok,
  reviewTurn,
  scriptedRunner,
  tempWorkspace,
  writeLastMessage,
} from "./helpers.js";

describe("CLI", () => {
  it("lists help", async () => {
    const lines: string[] = [];
    try {
      await runCli(["node", "ai-bridge", "--help"], {
        log: (message) => lines.push(message),
        error: (message) => lines.push(message),
        runner: scriptedRunner(async () => ok()),
        exitOverride: true,
      });
    } catch {
      // commander exitOverride throws on help
    }
    const text = lines.join("\n");
    expect(text).toContain("run");
    expect(text).toContain("resume");
    expect(text).toContain("answer");
    expect(text).toContain("doctor");
    expect(text).toContain("serve");
    expect(text).toContain("config");
  });

  it("runs an end-to-end feature through the CLI with mocked CLIs", async () => {
    const workspace = await tempWorkspace();
    const logs: string[] = [];
    const runner = scriptedRunner(async (command, args) => {
      const git = await gitPassthrough(command, args);
      if (git) return git;
      if (command === "codex") {
        const payload = args.includes("resume") ? reviewTurn() : analysisTurn();
        await writeLastMessage(args, payload);
        return ok(
          [
            JSON.stringify({ type: "thread.started", thread_id: "thread-cli" }),
            JSON.stringify({
              type: "item.completed",
              item: { id: "i", type: "agent_message", text: JSON.stringify(payload) },
            }),
          ].join("\n"),
        );
      }
      if (command === "copilot") return ok(copilotDone());
      return ok();
    });

    await runCli(
      ["node", "ai-bridge", "run", "Add a health check", "-C", workspace, "--no-interactive"],
      {
        log: (message) => logs.push(message),
        error: () => undefined,
        runner,
        env: {},
      },
    );

    const output = logs.join("\n");
    expect(output).toMatch(/Status:\s+approved/);
    expect(output).toContain("Feature:");
  });

  it("lists saved features", async () => {
    const workspace = await tempWorkspace();
    const runner = scriptedRunner(async (command, args) => {
      const git = await gitPassthrough(command, args);
      if (git) return git;
      if (command === "codex") {
        const payload = args.includes("resume") ? reviewTurn() : analysisTurn();
        await writeLastMessage(args, payload);
        return ok(
          [
            JSON.stringify({ type: "thread.started", thread_id: "t" }),
            JSON.stringify({
              type: "item.completed",
              item: { id: "i", type: "agent_message", text: JSON.stringify(payload) },
            }),
          ].join("\n"),
        );
      }
      if (command === "copilot") return ok(copilotDone());
      return ok();
    });

    await runCli(["node", "ai-bridge", "run", "Health", "-C", workspace, "--no-interactive"], {
      log: () => undefined,
      error: () => undefined,
      runner,
      env: {},
    });

    const logs: string[] = [];
    await runCli(["node", "ai-bridge", "list", "-C", workspace], {
      log: (message) => logs.push(message),
      error: () => undefined,
      runner,
      env: {},
    });
    expect(logs.join("\n")).toMatch(/approved/);
  });
});

describe("doctor", () => {
  it("reports missing binaries", async () => {
    const checks = await runDoctor(
      scriptedRunner(async (command) => {
        throw new ProcessError(command, ["--version"], fail("missing"), `Command not found: ${command}`);
      }),
      { codex: "codex", copilot: "copilot" },
    );
    expect(checks.every((check) => !check.ok)).toBe(true);
    expect(formatDoctor(checks)).toContain("FAIL");
  });

  it("reports healthy CLIs", async () => {
    const checks = await runDoctor(
      scriptedRunner(async (command, args) => {
        if (command === "codex" && args[0] === "login") return ok("Logged in as user");
        if (command === "codex") return ok("codex-cli 0.70.0");
        if (command === "copilot") return ok("GitHub Copilot CLI 1.0.20");
        if (command === "git") return ok("git version 2.43.0");
        return ok();
      }),
      { codex: "codex", copilot: "copilot" },
    );
    expect(checks.every((check) => check.ok)).toBe(true);
  });
});
