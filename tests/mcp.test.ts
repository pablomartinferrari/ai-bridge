import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CopilotAdapter } from "../src/adapters/copilot.js";
import { runCli } from "../src/cli.js";
import type { BridgeConfig } from "../src/mcp/config.js";
import { resolveConfig } from "../src/mcp/config.js";
import { startMcpHttpServer, type ServeHandle } from "../src/mcp/server.js";
import type { ProcessRunner } from "../src/process.js";
import {
  copilotDone,
  copilotQuestions,
  gitPassthrough,
  ok,
  scriptedRunner,
  tempWorkspace,
} from "./helpers.js";

const TOKEN = "test-token-" + "a".repeat(48);

interface JsonRpc {
  jsonrpc?: string;
  id?: number;
  result?: {
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
    tools?: Array<{ name: string; annotations?: Record<string, unknown> }>;
    protocolVersion?: string;
  };
  error?: { code: number; message: string };
}

async function rpc(
  mcpUrl: string,
  token: string | undefined,
  method: string,
  params: unknown,
  id = 1,
): Promise<{ status: number; body: JsonRpc; text: string }> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(mcpUrl, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const text = await response.text();
  return { status: response.status, body: parseMcpBody(text), text };
}

function parseMcpBody(text: string): JsonRpc {
  const trimmed = text.trim();
  if (!trimmed) return {};
  if (trimmed.startsWith("{")) {
    return JSON.parse(trimmed) as JsonRpc;
  }
  const payloads: JsonRpc[] = [];
  for (const block of trimmed.split(/\n\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .join("\n");
    if (!data) continue;
    try {
      payloads.push(JSON.parse(data) as JsonRpc);
    } catch {
      // ignore keepalives
    }
  }
  return payloads.find((item) => item.result || item.error) ?? payloads.at(-1) ?? {};
}

function toolPayload(body: JsonRpc): unknown {
  const text = body.result?.content?.[0]?.text;
  expect(text, `expected tool text, got ${JSON.stringify(body)}`).toBeTruthy();
  try {
    return JSON.parse(text!);
  } catch {
    return text;
  }
}

async function startHandle(options: {
  workspace: string;
  runner?: ProcessRunner;
  holdCopilot?: Promise<void>;
}): Promise<ServeHandle> {
  const configDir = await mkdtemp(join(tmpdir(), "ai-bridge-cfg-"));
  const config: BridgeConfig = resolveConfig({
    env: {},
    configPath: join(configDir, "config.json"),
    token: TOKEN,
    host: "127.0.0.1",
    port: 0,
    projects: [{ id: "packfiles", name: "packfiles", path: options.workspace }],
    timeoutSeconds: 15,
  });
  const runner =
    options.runner ??
    scriptedRunner(async (command, args) => {
      const git = await gitPassthrough(command, args);
      if (git) return git;
      if (command === "copilot") {
        if (options.holdCopilot) await options.holdCopilot;
        return ok(copilotDone());
      }
      return ok();
    });
  return startMcpHttpServer({
    config,
    runner,
    copilot: new CopilotAdapter({ runner, bin: "copilot" }),
  });
}

describe("MCP auth and discovery", () => {
  const handles: ServeHandle[] = [];
  afterEach(async () => {
    while (handles.length) await handles.pop()!.close();
  });

  it("rejects missing and invalid bearer tokens on /mcp", async () => {
    const workspace = await tempWorkspace();
    const handle = await startHandle({ workspace });
    handles.push(handle);
    const mcpUrl = `${handle.url}/mcp`;

    const missing = await rpc(mcpUrl, undefined, "tools/list", {});
    expect(missing.status).toBe(401);

    const bad = await rpc(mcpUrl, "wrong-token", "tools/list", {});
    expect(bad.status).toBe(401);
  });

  it("serves OAuth discovery without a bearer token", async () => {
    const workspace = await tempWorkspace();
    const handle = await startHandle({ workspace });
    handles.push(handle);

    const asMeta = await fetch(`${handle.url}/.well-known/oauth-authorization-server`);
    expect(asMeta.status).toBe(200);
    const asJson = (await asMeta.json()) as {
      issuer: string;
      authorization_endpoint: string;
      token_endpoint: string;
      registration_endpoint: string;
      code_challenge_methods_supported: string[];
      token_endpoint_auth_methods_supported: string[];
    };
    expect(asJson.issuer).toBe(handle.publicBaseUrl);
    expect(asJson.authorization_endpoint).toContain("/oauth/authorize");
    expect(asJson.token_endpoint).toContain("/oauth/token");
    expect(asJson.registration_endpoint).toContain("/oauth/register");
    expect(asJson.code_challenge_methods_supported).toContain("S256");
    expect(asJson.token_endpoint_auth_methods_supported).toContain("none");

    const prMeta = await fetch(`${handle.url}/.well-known/oauth-protected-resource/mcp`);
    expect(prMeta.status).toBe(200);
    const prJson = (await prMeta.json()) as { resource: string; authorization_servers: string[] };
    expect(prJson.resource).toContain("/mcp");
    expect(prJson.authorization_servers[0]).toBe(handle.publicBaseUrl);

    const health = await fetch(`${handle.url}/health`);
    expect(health.status).toBe(200);
  });

  it("issues an access token via PKCE OAuth and accepts it on /mcp", async () => {
    const workspace = await tempWorkspace();
    const handle = await startHandle({ workspace });
    handles.push(handle);

    const register = await fetch(`${handle.url}/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        redirect_uris: ["http://127.0.0.1:9/cb"],
        token_endpoint_auth_method: "none",
      }),
    });
    expect(register.status).toBe(201);
    const registered = (await register.json()) as { client_id: string };
    expect(registered.client_id).toMatch(/^chatgpt-/);

    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const authorize = await fetch(`${handle.url}/oauth/authorize`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      redirect: "manual",
      body: new URLSearchParams({
        client_id: registered.client_id,
        redirect_uri: "http://127.0.0.1:9/cb",
        state: "st",
        code_challenge: challenge,
        code_challenge_method: "S256",
        token: TOKEN,
      }),
    });
    expect(authorize.status).toBe(302);
    const location = authorize.headers.get("location") ?? "";
    const redirected = new URL(location);
    expect(redirected.searchParams.get("code")).toBeTruthy();
    expect(redirected.searchParams.get("iss")).toBe(handle.publicBaseUrl);

    const tokenRes = await fetch(`${handle.url}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: redirected.searchParams.get("code")!,
        redirect_uri: "http://127.0.0.1:9/cb",
        client_id: registered.client_id,
        code_verifier: verifier,
      }),
    });
    expect(tokenRes.status).toBe(200);
    const issued = (await tokenRes.json()) as { access_token: string; token_type: string };
    expect(issued.token_type).toBe("Bearer");
    expect(issued.access_token.startsWith("at_")).toBe(true);

    const listed = await rpc(`${handle.url}/mcp`, issued.access_token, "tools/list", {});
    expect(listed.status).toBe(200);
    const names = (listed.body.result?.tools ?? []).map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "list_projects",
        "get_project_overview",
        "read_file",
        "search_code",
        "start_feature",
        "get_feature_status",
        "get_pending_questions",
        "answer_question",
        "send_followup",
        "get_diff",
        "approve_feature",
      ]),
    );
    const start = listed.body.result?.tools?.find((t) => t.name === "start_feature");
    const list = listed.body.result?.tools?.find((t) => t.name === "list_projects");
    expect(list?.annotations?.readOnlyHint).toBe(true);
    expect(start?.annotations?.readOnlyHint).toBe(false);
  });
});

describe("MCP tools with Copilot mocked", () => {
  const handles: ServeHandle[] = [];
  afterEach(async () => {
    while (handles.length) await handles.pop()!.close();
  });

  it("lists, overviews, reads, and searches only inside the allowlist", async () => {
    const workspace = await tempWorkspace();
    await mkdir(join(workspace, "src"), { recursive: true });
    await writeFile(join(workspace, "README.md"), "# Packfiles\nsearch-me-token\n", "utf8");
    await writeFile(join(workspace, "src", "index.ts"), "export const pack = 1;\n", "utf8");
    const handle = await startHandle({ workspace });
    handles.push(handle);
    const mcpUrl = `${handle.url}/mcp`;

    const projects = await rpc(mcpUrl, TOKEN, "tools/call", {
      name: "list_projects",
      arguments: {},
    });
    expect(projects.status).toBe(200);
    expect(projects.body.result?.isError).toBeFalsy();
    const listed = toolPayload(projects.body) as { projects: Array<{ id: string }> };
    expect(listed.projects.map((p) => p.id)).toEqual(["packfiles"]);

    const overview = await rpc(mcpUrl, TOKEN, "tools/call", {
      name: "get_project_overview",
      arguments: { project: "packfiles" },
    });
    const overviewBody = toolPayload(overview.body) as { readmeExcerpt?: string; topLevel: string[] };
    expect(overviewBody.readmeExcerpt).toContain("Packfiles");
    expect(overviewBody.topLevel.some((name) => name.startsWith("src"))).toBe(true);

    const file = await rpc(mcpUrl, TOKEN, "tools/call", {
      name: "read_file",
      arguments: { project: "packfiles", path: "src/index.ts" },
    });
    const fileBody = toolPayload(file.body) as { content: string };
    expect(fileBody.content).toContain("export const pack");

    const escaped = await rpc(mcpUrl, TOKEN, "tools/call", {
      name: "read_file",
      arguments: { project: "packfiles", path: "../secret.txt" },
    });
    expect(escaped.body.result?.isError).toBe(true);
    expect(escaped.body.result?.content?.[0]?.text).toMatch(/escape|Absolute|not allowed/i);

    const unknown = await rpc(mcpUrl, TOKEN, "tools/call", {
      name: "read_file",
      arguments: { project: "not-allowlisted", path: "README.md" },
    });
    expect(unknown.body.result?.isError).toBe(true);

    const search = await rpc(mcpUrl, TOKEN, "tools/call", {
      name: "search_code",
      arguments: { project: "packfiles", query: "search-me-token" },
    });
    const hits = toolPayload(search.body) as { hits: Array<{ path: string }> };
    expect(hits.hits.some((hit) => hit.path === "README.md")).toBe(true);
  });

  it("starts a feature, returns immediately, then reports Copilot status", async () => {
    const workspace = await tempWorkspace();
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const handle = await startHandle({ workspace, holdCopilot: hold });
    handles.push(handle);
    const mcpUrl = `${handle.url}/mcp`;

    const started = await rpc(mcpUrl, TOKEN, "tools/call", {
      name: "start_feature",
      arguments: {
        project: "packfiles",
        title: "Add health check",
        acceptance_criteria: ["GET /health returns 200"],
      },
    });
    const startBody = toolPayload(started.body) as { feature_id: string; job: string };
    expect(startBody.job).toBe("running");
    expect(startBody.feature_id).toBeTruthy();

    await expect
      .poll(async () => {
        const direct = (await handle.bridge.getFeatureStatus(startBody.feature_id)) as { job: string };
        const viaMcp = await rpc(mcpUrl, TOKEN, "tools/call", {
          name: "get_feature_status",
          arguments: { feature_id: startBody.feature_id },
        });
        const payload = toolPayload(viaMcp.body) as { job: string };
        return direct.job === "running" && payload.job === "running";
      })
      .toBe(true);

    release();
    await handle.bridge.jobs.wait(startBody.feature_id);

    const after = await rpc(mcpUrl, TOKEN, "tools/call", {
      name: "get_feature_status",
      arguments: { feature_id: startBody.feature_id },
    });
    const afterBody = toolPayload(after.body) as { job: string; status: string; summary?: string };
    expect(afterBody.job).toBe("idle");
    expect(afterBody.status).toBe("reviewing");
    expect(afterBody.summary).toContain("health");
  });

  it("relays Copilot questions, follow-ups, diffs, and approval", async () => {
    const workspace = await tempWorkspace();
    let calls = 0;
    const runner = scriptedRunner(async (command, args) => {
      const git = await gitPassthrough(command, args);
      if (git) return git;
      if (command === "copilot") {
        calls += 1;
        if (calls === 1) {
          return ok(
            copilotQuestions([{ id: "q-auth", to: "analyst", text: "Public health route?" }]),
          );
        }
        return ok(copilotDone("Applied answers and implemented GET /health"));
      }
      return ok();
    });
    const handle = await startHandle({ workspace, runner });
    handles.push(handle);
    const mcpUrl = `${handle.url}/mcp`;

    const started = await rpc(mcpUrl, TOKEN, "tools/call", {
      name: "start_feature",
      arguments: {
        project: "packfiles",
        title: "Health",
        acceptance_criteria: ["GET /health returns { ok: true }"],
      },
    });
    const startBody = toolPayload(started.body) as { feature_id: string };
    await handle.bridge.jobs.wait(startBody.feature_id);

    const pending = await rpc(mcpUrl, TOKEN, "tools/call", {
      name: "get_pending_questions",
      arguments: { feature_id: startBody.feature_id },
    });
    const pendingBody = toolPayload(pending.body) as {
      questions: Array<{ id: string; text: string }>;
    };
    expect(pendingBody.questions[0]?.id).toBe("q-auth");

    const answered = await rpc(mcpUrl, TOKEN, "tools/call", {
      name: "answer_question",
      arguments: {
        feature_id: startBody.feature_id,
        question_id: "q-auth",
        answer: "Yes, public.",
      },
    });
    expect((toolPayload(answered.body) as { job: string }).job).toBe("running");
    await handle.bridge.jobs.wait(startBody.feature_id);

    const follow = await rpc(mcpUrl, TOKEN, "tools/call", {
      name: "send_followup",
      arguments: {
        feature_id: startBody.feature_id,
        instructions: "Add a unit test for GET /health.",
      },
    });
    expect((toolPayload(follow.body) as { job: string }).job).toBe("running");
    await handle.bridge.jobs.wait(startBody.feature_id);

    const diff = await rpc(mcpUrl, TOKEN, "tools/call", {
      name: "get_diff",
      arguments: { feature_id: startBody.feature_id },
    });
    const diffBody = toolPayload(diff.body) as { diff: string };
    expect(diffBody.diff).toContain("src/health.ts");

    const approved = await rpc(mcpUrl, TOKEN, "tools/call", {
      name: "approve_feature",
      arguments: { feature_id: startBody.feature_id },
    });
    expect((toolPayload(approved.body) as { status: string }).status).toBe("approved");
  });

  it("refuses to start without allowlisted projects or a token", async () => {
    const workspace = await tempWorkspace();
    const configDir = await mkdtemp(join(tmpdir(), "ai-bridge-cfg-"));
    await expect(
      startMcpHttpServer({
        config: resolveConfig({
          env: {},
          configPath: join(configDir, "config.json"),
          token: "",
          projects: [{ id: "packfiles", name: "packfiles", path: workspace }],
        }),
        runner: scriptedRunner(async () => ok()),
      }),
    ).rejects.toThrow(/token/i);

    await expect(
      startMcpHttpServer({
        config: resolveConfig({
          env: {},
          configPath: join(configDir, "config.json"),
          token: TOKEN,
          projects: [],
        }),
        runner: scriptedRunner(async () => ok()),
      }),
    ).rejects.toThrow(/allowlist/i);
  });

  it("writes an audit log for every tool call", async () => {
    const workspace = await tempWorkspace();
    const handle = await startHandle({ workspace });
    handles.push(handle);
    await rpc(`${handle.url}/mcp`, TOKEN, "tools/call", {
      name: "list_projects",
      arguments: {},
    });
    const log = await readFile(handle.bridge.audit.file(), "utf8");
    expect(log).toContain('"tool":"list_projects"');
    expect(log).toContain('"ok":true');
  });
});

describe("config CLI", () => {
  it("inits a config with a project allowlist", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ai-bridge-cfg-"));
    const configPath = join(dir, "config.json");
    const workspace = await tempWorkspace();
    const logs: string[] = [];
    await runCli(
      [
        "node",
        "ai-bridge",
        "config",
        "init",
        "--config",
        configPath,
        "--project",
        `packfiles=${workspace}`,
      ],
      {
        log: (message) => logs.push(message),
        error: (message) => logs.push(message),
        runner: scriptedRunner(async () => ok()),
        env: {},
        exitOverride: true,
      },
    );
    const saved = JSON.parse(await readFile(configPath, "utf8")) as {
      token: string;
      projects: Array<{ id: string }>;
    };
    expect(saved.token.length).toBeGreaterThan(20);
    expect(saved.projects[0]?.id).toBe("packfiles");
    expect(logs.join("\n")).toContain("Wrote");
  });
});
