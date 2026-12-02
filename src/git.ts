import type { ProcessRunner } from "./process.js";
import type { WorkspaceSnapshot } from "./types.js";

const DEFAULT_DIFF_LIMIT = 200_000;

export async function captureWorkspaceSnapshot(
  cwd: string,
  runner: ProcessRunner,
  limit = DEFAULT_DIFF_LIMIT,
): Promise<WorkspaceSnapshot> {
  const status = await git(runner, cwd, ["status", "--short"]);
  if (status.missing) {
    return {
      status: "",
      diff: "(workspace is not a git repository; no diff captured)",
      truncated: false,
    };
  }

  const diff = await git(runner, cwd, ["diff", "--no-color", "HEAD"]);
  const untracked = await git(runner, cwd, [
    "ls-files",
    "--others",
    "--exclude-standard",
  ]);

  let body = [
    "## git status --short",
    status.stdout || "(clean)",
    "",
    "## git diff HEAD",
    diff.stdout || "(no staged or unstaged changes vs HEAD)",
    "",
    "## untracked files",
    untracked.stdout || "(none)",
  ].join("\n");

  let truncated = false;
  if (body.length > limit) {
    body = `${body.slice(0, limit)}\n\n[truncated ${body.length - limit} characters]`;
    truncated = true;
  }

  return { status: status.stdout, diff: body, truncated };
}

async function git(
  runner: ProcessRunner,
  cwd: string,
  args: string[],
): Promise<{ stdout: string; missing: boolean }> {
  try {
    const result = await runner("git", args, { cwd, timeoutMs: 30_000 });
    if (result.exitCode !== 0) {
      const combined = `${result.stdout}\n${result.stderr}`;
      if (/not a git repository/i.test(combined)) {
        return { stdout: "", missing: true };
      }
      return {
        stdout: (result.stdout || result.stderr).trim(),
        missing: false,
      };
    }
    return { stdout: result.stdout.trim(), missing: false };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/not found/i.test(message)) {
      return { stdout: "(git is not installed)", missing: true };
    }
    throw err;
  }
}

export function formatSnapshotForPrompt(snapshot: WorkspaceSnapshot): string {
  return snapshot.diff;
}
