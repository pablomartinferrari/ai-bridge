import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

export interface AuditEvent {
  at: string;
  tool?: string;
  method?: string;
  path?: string;
  projectId?: string;
  featureId?: string;
  ok: boolean;
  durationMs: number;
  error?: string;
  detail?: Record<string, unknown>;
}

export class AuditLog {
  constructor(private readonly dir: string) {}

  file(): string {
    return join(this.dir, "logs", "mcp.jsonl");
  }

  async write(event: AuditEvent): Promise<void> {
    const line = `${JSON.stringify(event)}\n`;
    await mkdir(join(this.dir, "logs"), { recursive: true });
    await appendFile(this.file(), line, "utf8");
  }
}

export function redactArgs(args: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    const lower = key.toLowerCase();
    if (lower.includes("token") || lower.includes("secret") || lower.includes("password") || lower.includes("authorization")) {
      copy[key] = "[redacted]";
    } else if (typeof value === "string" && value.length > 500) {
      copy[key] = `${value.slice(0, 120)}…(${value.length} chars)`;
    } else {
      copy[key] = value;
    }
  }
  return copy;
}
