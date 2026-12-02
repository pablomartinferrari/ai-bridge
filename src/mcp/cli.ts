import type { Command } from "commander";
import { resolve } from "node:path";
import type { ProcessRunner } from "../process.js";
import { parseProjectFlag, type ProjectEntry } from "./allowlist.js";
import {
  generateToken,
  loadConfigFile,
  resolveConfig,
  saveConfigFile,
  type RawConfigFile,
} from "./config.js";
import { startMcpHttpServer } from "./server.js";
import { startTunnel } from "./tunnel.js";

export interface ServeCliIo {
  log: (message: string) => void;
  error: (message: string) => void;
  runner: ProcessRunner;
  env?: NodeJS.ProcessEnv;
}

export function registerServeCommands(program: Command, io: ServeCliIo): void {
  const env = io.env ?? process.env;

  program
    .command("serve")
    .description("Run the ChatGPT MCP connector (Streamable HTTP) on this machine")
    .option("--config <path>", "config JSON path", env.AI_BRIDGE_CONFIG)
    .option("--host <host>", "bind address", env.AI_BRIDGE_HOST ?? "127.0.0.1")
    .option("-p, --port <n>", "listen port", env.AI_BRIDGE_PORT ?? "8742")
    .option("--token <token>", "bearer token (or AI_BRIDGE_TOKEN)")
    .option("--public-url <url>", "HTTPS URL ChatGPT should use (tunnel)")
    .option("--project <id=path>", "allowlisted project (repeatable)", collect, [] as string[])
    .option("--allowed-host <host>", "extra Host header allowlist entry", collect, [] as string[])
    .option("--tunnel <provider>", "start ngrok or cloudflare tunnel")
    .option("--copilot-bin <path>", "Copilot CLI binary", env.AI_BRIDGE_COPILOT_BIN ?? "copilot")
    .option("--copilot-allow-all", "pass --allow-all-tools to Copilot", false)
    .option("--timeout-seconds <n>", "Copilot timeout", env.AI_BRIDGE_TIMEOUT_SECONDS ?? "900")
    .action(async (opts) => {
      const configPath = opts.config
        ? resolve(String(opts.config))
        : env.AI_BRIDGE_CONFIG
          ? resolve(String(env.AI_BRIDGE_CONFIG))
          : defaultPath(env);
      const file = await loadConfigFile(configPath);
      let token = String(opts.token ?? env.AI_BRIDGE_TOKEN ?? file.token ?? "");
      let generated = false;
      const cliProjects = (opts.project as string[]).map(parseProjectFlag);
      if (!token) {
        token = generateToken();
        generated = true;
      }
      if (generated || (!file.token && token)) {
        await saveConfigFile(configPath, {
          ...file,
          token,
          projects: mergeRawProjects(file.projects, cliProjects),
          host: String(opts.host),
          port: Number(opts.port),
        });
      }
      const config = resolveConfig({
        env,
        configPath,
        file: { ...file, token },
        token,
        host: String(opts.host),
        port: Number(opts.port),
        publicBaseUrl: opts.publicUrl ? String(opts.publicUrl) : undefined,
        allowedHosts: opts.allowedHost as string[],
        projects: cliProjects,
        copilotBin: String(opts.copilotBin),
        copilotAllowAllTools: opts.copilotAllowAll ? true : undefined,
        timeoutSeconds: Number(opts.timeoutSeconds),
      });
      if (generated) {
        io.error(`Generated AI_BRIDGE_TOKEN and saved to ${config.configPath}`);
      }

      const handle = await startMcpHttpServer({
        config,
        runner: io.runner,
      });

      let tunnelStop: (() => void) | undefined;
      const tunnel = opts.tunnel ? String(opts.tunnel).toLowerCase() : "";
      if (tunnel === "ngrok" || tunnel === "cloudflare") {
        const opened = await startTunnel(tunnel, Number(new URL(handle.url).port), io.error);
        handle.setPublicBaseUrl(opened.url);
        tunnelStop = opened.stop;
        io.error(`Tunnel: ${opened.url}`);
      } else if (tunnel) {
        throw new Error(`Unknown --tunnel ${tunnel}. Use ngrok or cloudflare.`);
      }

      io.log(`ai-bridge MCP listening on ${handle.url}/mcp`);
      io.log(`Public MCP URL: ${handle.mcpUrl}`);
      io.log(`Projects: ${config.projects.map((p) => `${p.id}=${p.path}`).join(", ") || "(none)"}`);
      io.log("In ChatGPT: Settings → Apps → Advanced settings → Developer mode, then create a custom MCP server.");
      io.log("Connection: Streamable HTTP. Server URL: the Public MCP URL above. Authentication: OAuth.");
      io.log("On the authorize page, paste the AI_BRIDGE_TOKEN from this machine.");
      if (generated) io.log(`Token (keep private): ${token}`);

      const shutdown = async () => {
        tunnelStop?.();
        await handle.close();
        process.exit(0);
      };
      process.on("SIGINT", () => void shutdown());
      process.on("SIGTERM", () => void shutdown());
    });

  const configCmd = program.command("config").description("Manage ~/.ai-bridge/config.json");

  configCmd
    .command("init")
    .description("Create a config file with a generated token")
    .option("--config <path>", "config JSON path")
    .option("--project <id=path>", "allowlisted project (repeatable)", collect, [] as string[])
    .action(async (opts) => {
      const path = opts.config ? resolve(String(opts.config)) : defaultPath(env);
      const existing = await loadConfigFile(path);
      const token = existing.token || generateToken();
      const projects = mergeRawProjects(
        existing.projects,
        (opts.project as string[]).map(parseProjectFlag),
      );
      const next: RawConfigFile = { ...existing, token, projects };
      await saveConfigFile(path, next);
      io.log(`Wrote ${path}`);
      io.log(`Token: ${token}`);
    });

  configCmd
    .command("add-project")
    .description("Allowlist a folder")
    .argument("<id>", "short id, e.g. packfiles")
    .argument("<path>", "absolute folder, e.g. C:\\dev\\packfiles")
    .option("--config <path>", "config JSON path")
    .action(async (id: string, folder: string, opts) => {
      const path = opts.config ? resolve(String(opts.config)) : defaultPath(env);
      const existing = await loadConfigFile(path);
      const entry = parseProjectFlag(`${id}=${folder}`);
      const projects = mergeRawProjects(existing.projects, [entry]);
      await saveConfigFile(path, {
        ...existing,
        token: existing.token || generateToken(),
        projects,
      });
      io.log(`Added ${entry.id} → ${entry.path} in ${path}`);
    });

  configCmd
    .command("show")
    .description("Print the resolved config (token redacted)")
    .option("--config <path>", "config JSON path")
    .action(async (opts) => {
      const path = opts.config ? resolve(String(opts.config)) : defaultPath(env);
      const file = await loadConfigFile(path);
      const resolved = resolveConfig({ env, configPath: path, file });
      io.log(
        JSON.stringify(
          {
            configPath: resolved.configPath,
            host: resolved.host,
            port: resolved.port,
            publicBaseUrl: resolved.publicBaseUrl,
            projects: resolved.projects,
            token: resolved.token ? "[set]" : "[missing]",
          },
          null,
          2,
        ),
      );
    });
}

function defaultPath(env: NodeJS.ProcessEnv): string {
  return resolveConfig({ env }).configPath;
}

function mergeRawProjects(
  existing: RawConfigFile["projects"],
  extra: ProjectEntry[],
): NonNullable<RawConfigFile["projects"]> {
  const map = new Map<string, { id: string; name?: string; path: string }>();
  for (const project of existing ?? []) map.set(project.id, project);
  for (const project of extra) map.set(project.id, project);
  return [...map.values()];
}

function collect(value: string, previous: string[]): string[] {
  return previous.concat([value]);
}
