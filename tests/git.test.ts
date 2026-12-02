import { describe, expect, it } from "vitest";
import { captureWorkspaceSnapshot } from "../src/git.js";
import { fail, ok, scriptedRunner } from "./helpers.js";

describe("captureWorkspaceSnapshot", () => {
  it("formats status, diff, and untracked files", async () => {
    const snapshot = await captureWorkspaceSnapshot(
      "/repo",
      scriptedRunner(async (_command, args) => {
        if (args[0] === "status") return ok(" M src/app.ts");
        if (args[0] === "diff") return ok("diff --git a/src/app.ts");
        if (args[0] === "ls-files") return ok("notes.txt");
        return ok();
      }),
    );
    expect(snapshot.status).toBe("M src/app.ts");
    expect(snapshot.diff).toContain("## git status --short");
    expect(snapshot.diff).toContain("diff --git a/src/app.ts");
    expect(snapshot.diff).toContain("notes.txt");
    expect(snapshot.truncated).toBe(false);
  });

  it("handles a non-git workspace", async () => {
    const snapshot = await captureWorkspaceSnapshot(
      "/tmp/not-git",
      scriptedRunner(async () => fail("fatal: not a git repository")),
    );
    expect(snapshot.diff).toMatch(/not a git repository/i);
  });

  it("truncates large diffs", async () => {
    const snapshot = await captureWorkspaceSnapshot(
      "/repo",
      scriptedRunner(async (_command, args) => {
        if (args[0] === "diff") return ok("x".repeat(5000));
        return ok("");
      }),
      200,
    );
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.diff).toContain("truncated");
  });
});
