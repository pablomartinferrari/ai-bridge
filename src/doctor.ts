import { ProcessError, type ProcessRunner } from "./process.js";

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export async function runDoctor(
  runner: ProcessRunner,
  bins: { codex: string; copilot: string },
): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];
  checks.push(await checkCommand(runner, "Codex CLI", bins.codex, ["--version"]));
  checks.push(
    await checkCommand(runner, "Codex login", bins.codex, ["login", "status"], {
      treatNonZeroAsFail: true,
      hint: "Run `codex login` and sign in with your ChatGPT account.",
    }),
  );
  checks.push(await checkCommand(runner, "Copilot CLI", bins.copilot, ["--version"]));
  checks.push(await checkCommand(runner, "git", "git", ["--version"]));
  return checks;
}

async function checkCommand(
  runner: ProcessRunner,
  name: string,
  bin: string,
  args: string[],
  options: { treatNonZeroAsFail?: boolean; hint?: string } = {},
): Promise<DoctorCheck> {
  try {
    const result = await runner(bin, args, { timeoutMs: 20_000 });
    if (options.treatNonZeroAsFail && result.exitCode !== 0) {
      return {
        name,
        ok: false,
        detail: `${(result.stdout || result.stderr).trim() || `exit ${result.exitCode}`}${
          options.hint ? ` ${options.hint}` : ""
        }`,
      };
    }
    const detail = (result.stdout || result.stderr).trim().split("\n")[0] ?? "ok";
    return { name, ok: true, detail };
  } catch (err) {
    if (err instanceof ProcessError) {
      return { name, ok: false, detail: err.message };
    }
    return {
      name,
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

export function formatDoctor(checks: DoctorCheck[]): string {
  return checks
    .map((check) => `${check.ok ? "ok" : "FAIL"}  ${check.name}: ${check.detail}`)
    .join("\n");
}
