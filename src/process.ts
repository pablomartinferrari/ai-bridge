import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";

export interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
}

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  stdin?: string;
}

export type ProcessRunner = (
  command: string,
  args: string[],
  options?: RunOptions,
) => Promise<RunResult>;

export class ProcessError extends Error {
  readonly result: RunResult;
  readonly command: string;
  readonly args: string[];

  constructor(command: string, args: string[], result: RunResult, message?: string) {
    super(
      message ??
        `${command} exited with code ${result.exitCode}${
          result.stderr ? `\n${result.stderr.trim()}` : ""
        }`,
    );
    this.name = "ProcessError";
    this.command = command;
    this.args = args;
    this.result = result;
  }
}

export function formatCommand(command: string, args: string[]): string {
  return [command, ...args.map(quoteArg)].join(" ");
}

function quoteArg(arg: string): string {
  if (/^[A-Za-z0-9_./:=@-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export const spawnRunner: ProcessRunner = (command, args, options = {}) => {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (result: RunResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    if (options.stdin != null) {
      child.stdin.write(options.stdin);
    }
    child.stdin.end();

    const timeout =
      options.timeoutMs && options.timeoutMs > 0
        ? setTimeout(() => {
            child.kill("SIGTERM");
            setTimeout(() => child.kill("SIGKILL"), 5_000).unref();
            finish({
              stdout,
              stderr: `${stderr}\nTimed out after ${options.timeoutMs}ms`.trim(),
              exitCode: null,
              signal: "SIGTERM",
            });
          }, options.timeoutMs)
        : undefined;

    child.on("error", (err: NodeJS.ErrnoException) => {
      if (timeout) clearTimeout(timeout);
      if (err.code === "ENOENT") {
        reject(
          new ProcessError(
            command,
            args,
            { stdout, stderr, exitCode: null, signal: null },
            `Command not found: ${command}. Install it and ensure it is on PATH${
              isAbsolute(command) ? "" : ` (looked up as "${command}")`
            }.`,
          ),
        );
        return;
      }
      reject(err);
    });

    child.on("close", (exitCode, signal) => {
      if (timeout) clearTimeout(timeout);
      finish({ stdout, stderr, exitCode, signal });
    });
  });
};
