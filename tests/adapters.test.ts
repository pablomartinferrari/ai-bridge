import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CodexAdapter } from "../src/adapters/codex.js";
import { CopilotAdapter } from "../src/adapters/copilot.js";
import { CursorAdapter } from "../src/adapters/cursor.js";
import { createAdapters } from "../src/adapters/registry.js";
import { ProcessError } from "../src/process.js";
import { ANALYST_SCHEMA_FILENAME } from "../src/schema.js";
import {
  analysisTurn,
  codexJsonl,
  fail,
  ok,
  scriptedRunner,
  tempWorkspace,
  writeLastMessage,
  type SpawnCall,
} from "./helpers.js";

describe("CodexAdapter", () => {
  it("builds exec flags for a new session and parses thread_id", async () => {
    const workspace = await tempWorkspace();
    const artifactDir = join(workspace, "tmp");
    const calls: SpawnCall[] = [];
    const payload = analysisTurn();
    const adapter = new CodexAdapter({
      runner: scriptedRunner(async (command, args) => {
        expect(command).toBe("codex");
        await writeLastMessage(args, payload);
        return ok(codexJsonl("thread-1", payload));
      }, calls),
    });

    const result = await adapter.run({
      workspace,
      prompt: "analyze this",
      artifactDir,
      timeoutMs: 5_000,
    });

    expect(result.sessionId).toBe("thread-1");
    expect(JSON.parse(result.text)).toMatchObject({ title: payload.title });

    const args = calls[0]!.args;
    expect(args.slice(0, 6)).toEqual([
      "exec",
      "--json",
      "--sandbox",
      "read-only",
      "--ask-for-approval",
      "never",
    ]);
    expect(args).toContain("--output-schema");
    expect(args).toContain("--output-last-message");
    expect(args).toContain("-C");
    expect(args).toContain(workspace);
    expect(args.at(-1)).toBe("analyze this");
    expect(args).not.toContain("resume");

    const schema = JSON.parse(
      await readFile(join(artifactDir, ANALYST_SCHEMA_FILENAME), "utf8"),
    );
    expect(schema.title).toBe("AnalystTurn");
  });

  it("resumes with flags before the resume subcommand", async () => {
    const adapter = new CodexAdapter({
      runner: scriptedRunner(async () => ok("{}")),
      model: "gpt-5.4",
    });
    const args = adapter.buildArgs({
      workspace: "/repo",
      schemaPath: "/schema.json",
      lastMessagePath: "/last.json",
      sessionId: "thread-9",
      prompt: "review this",
    });
    expect(args.indexOf("-C")).toBeLessThan(args.indexOf("resume"));
    expect(args.indexOf("--sandbox")).toBeLessThan(args.indexOf("resume"));
    expect(args).toContain("--model");
    expect(args).toEqual(
      expect.arrayContaining(["resume", "thread-9", "review this"]),
    );
  });

  it("throws when codex exits non-zero", async () => {
    const workspace = await tempWorkspace();
    const adapter = new CodexAdapter({
      runner: scriptedRunner(async () => fail("not logged in")),
    });
    await expect(
      adapter.run({
        workspace,
        prompt: "x",
        artifactDir: join(workspace, "tmp"),
        timeoutMs: 1000,
      }),
    ).rejects.toBeInstanceOf(ProcessError);
  });
});

describe("CopilotAdapter", () => {
  it("starts a session with --prompt, --session-id, --no-ask-user, and allow-tool flags", async () => {
    const workspace = await tempWorkspace();
    const calls: SpawnCall[] = [];
    const adapter = new CopilotAdapter({
      runner: scriptedRunner(async () => ok("```ai-bridge\n{\"status\":\"done\"}\n```"), calls),
    });

    const result = await adapter.run({
      workspace,
      prompt: "implement it",
      artifactDir: join(workspace, "tmp"),
      timeoutMs: 1000,
    });

    expect(result.sessionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    const args = calls[0]!.args;
    expect(args[0]).toBe("--prompt");
    expect(args[1]).toBe("implement it");
    expect(args).toContain("--no-ask-user");
    expect(args).toContain("--silent");
    expect(args).toContain("-C");
    expect(args).toContain("--trust-folder");
    expect(args.some((arg) => arg.startsWith("--session-id="))).toBe(true);
    expect(args).toContain("--allow-tool=write");
    expect(args).toContain("--allow-tool=shell");
    expect(args.some((arg) => arg.startsWith("--resume="))).toBe(false);
  });

  it("resumes with --resume= and optional --allow-all-tools", async () => {
    const workspace = await tempWorkspace();
    const calls: SpawnCall[] = [];
    const adapter = new CopilotAdapter({
      allowAllTools: true,
      model: "gpt-5.4",
      runner: scriptedRunner(
        async () =>
          ok("done\nResume with copilot --resume=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee\n"),
        calls,
      ),
    });

    const result = await adapter.run({
      workspace,
      prompt: "continue",
      sessionId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      artifactDir: join(workspace, "tmp"),
      timeoutMs: 1000,
    });

    expect(result.sessionId).toBe("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
    const args = calls[0]!.args;
    expect(args).toContain("--resume=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
    expect(args).toContain("--allow-all-tools");
    expect(args).toContain("--model");
    expect(args).toContain("gpt-5.4");
  });
});

describe("CursorAdapter", () => {
  it("is registered as a stub", async () => {
    const adapters = createAdapters({
      runner: scriptedRunner(async () => ok()),
      implementer: "cursor",
    });
    expect(adapters.implementer).toBeInstanceOf(CursorAdapter);
    await expect(
      adapters.implementer.run({
        workspace: ".",
        prompt: "x",
        artifactDir: ".",
        timeoutMs: 1,
      }),
    ).rejects.toThrow(/not implemented yet/);
  });
});
