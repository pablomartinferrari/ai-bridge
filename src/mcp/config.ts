import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { normalizeProjectId, type ProjectEntry } from "./allowlist.js";

export interface BridgeConfig {
  token: string;
  host: string;
  port: number;
  publicBaseUrl?: string;
  allowedHosts: string[];
  projects: ProjectEntry[];
  copilotBin: string;
  copilotAllowAllTools: boolean;
  copilotAllowTools: string[];
  copilotModel?: string;
  timeoutMs: number;
  configDir: string;
  configPath: string;
}

export interface RawConfigFile {
  token?: string;
  host?: string;
  port?: number;
  publicBaseUrl?: string;
  allowedHosts?: string[];
  projects?: Array<{ id: string; name?: string; path: string }>;
  copilotBin?: string;
  copilotAllowAllTools?: boolean;
  copilotAllowTools?: string[];
  copilotModel?: string;
  timeoutSeconds?: number;
}

export function defaultConfigDir(): string {
  return join(homedir(), ".ai-bridge");
}

export function defaultConfigPath(configDir = defaultConfigDir()): string {
  return join(configDir, "config.json");
}

export async function loadConfigFile(path: string): Promise<RawConfigFile> {
  try {
    const raw = await readFile(path, "utf8");
    return JSON.parse(raw) as RawConfigFile;
  } catch (err) {
    const error = err as NodeJS.ErrnoException;
    if (error.code === "ENOENT") return {};
    throw err;
  }
}

export async function saveConfigFile(path: string, data: RawConfigFile): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

export function generateToken(): string {
  return randomBytes(32).toString("hex");
}

export interface ResolveConfigInput {
  env?: NodeJS.ProcessEnv;
  configPath?: string;
  file?: RawConfigFile;
  token?: string;
  host?: string;
  port?: number;
  publicBaseUrl?: string;
  allowedHosts?: string[];
  projects?: ProjectEntry[];
  copilotBin?: string;
  copilotAllowAllTools?: boolean;
  copilotAllowTools?: string[];
  copilotModel?: string;
  timeoutSeconds?: number;
}

export function resolveConfig(input: ResolveConfigInput): BridgeConfig {
  const env = input.env ?? process.env;
  const configPath = input.configPath
    ? resolve(input.configPath)
    : env.AI_BRIDGE_CONFIG
      ? resolve(env.AI_BRIDGE_CONFIG)
      : defaultConfigPath();
  const configDir = dirname(configPath);
  const file = input.file ?? {};

  const fileProjects = (file.projects ?? []).map((p) => ({
    id: normalizeProjectId(p.id),
    name: p.name?.trim() || normalizeProjectId(p.id),
    path: isAbsolute(p.path) ? p.path : resolve(configDir, p.path),
  }));
  const cliProjects = input.projects ?? [];
  const projects = mergeProjects(fileProjects, cliProjects);

  const token =
    input.token ||
    env.AI_BRIDGE_TOKEN ||
    file.token ||
    "";

  const publicBaseUrl = trimSlash(
    input.publicBaseUrl || env.AI_BRIDGE_PUBLIC_URL || file.publicBaseUrl || "",
  );

  const allowedHosts = unique([
    "localhost",
    "127.0.0.1",
    "[::1]",
    ...(file.allowedHosts ?? []),
    ...(input.allowedHosts ?? []),
    ...(env.AI_BRIDGE_ALLOWED_HOSTS ? env.AI_BRIDGE_ALLOWED_HOSTS.split(",") : []),
    ...(publicBaseUrl ? [hostnameOf(publicBaseUrl)] : []),
  ].filter(Boolean));

  return {
    token,
    host: input.host || env.AI_BRIDGE_HOST || file.host || "127.0.0.1",
    port: Number(input.port ?? env.AI_BRIDGE_PORT ?? file.port ?? 8742),
    publicBaseUrl: publicBaseUrl || undefined,
    allowedHosts,
    projects,
    copilotBin: input.copilotBin || env.AI_BRIDGE_COPILOT_BIN || file.copilotBin || "copilot",
    copilotAllowAllTools:
      input.copilotAllowAllTools ?? file.copilotAllowAllTools ?? false,
    copilotAllowTools:
      input.copilotAllowTools && input.copilotAllowTools.length > 0
        ? input.copilotAllowTools
        : (file.copilotAllowTools ?? ["write", "shell"]),
    copilotModel: input.copilotModel || env.AI_BRIDGE_COPILOT_MODEL || file.copilotModel,
    timeoutMs: Number(input.timeoutSeconds ?? file.timeoutSeconds ?? env.AI_BRIDGE_TIMEOUT_SECONDS ?? 900) * 1000,
    configDir,
    configPath,
  };
}

function mergeProjects(base: ProjectEntry[], extra: ProjectEntry[]): ProjectEntry[] {
  const map = new Map<string, ProjectEntry>();
  for (const project of [...base, ...extra]) {
    map.set(project.id, project);
  }
  return [...map.values()];
}

function unique(values: string[]): string[] {
  return [...new Set(values.map((v) => v.trim()).filter(Boolean))];
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

export function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url.replace(/^https?:\/\//, "").split("/")[0]?.split(":")[0] ?? "";
  }
}
