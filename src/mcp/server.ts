import {
  createMcpHandler,
  getOAuthProtectedResourceMetadataUrl,
  hostHeaderValidationResponse,
  oauthMetadataResponse,
  originValidationResponse,
  requireBearerAuth,
  type AuthInfo,
  type OAuthMetadata,
  type OAuthTokenVerifier,
} from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createServer, type Server } from "node:http";
import { CopilotAdapter } from "../adapters/copilot.js";
import type { ProcessRunner } from "../process.js";
import { BridgeAuth, isAllowedRedirect, parseBearer } from "./auth.js";
import { ChatGptBridge } from "./bridge.js";
import type { BridgeConfig } from "./config.js";
import { hostnameOf } from "./config.js";
import { authorizePage } from "./oauth-html.js";
import { createMcpServer } from "./tools.js";

export interface ServeHandle {
  url: string;
  mcpUrl: string;
  publicBaseUrl: string;
  token: string;
  close: () => Promise<void>;
  bridge: ChatGptBridge;
  setPublicBaseUrl: (url: string) => void;
}

export async function startMcpHttpServer(options: {
  config: BridgeConfig;
  runner: ProcessRunner;
  copilot?: CopilotAdapter;
}): Promise<ServeHandle> {
  const config = options.config;
  if (!config.token) {
    throw new Error("A bearer token is required. Set AI_BRIDGE_TOKEN or run with a generated config.");
  }
  if (config.projects.length === 0) {
    throw new Error("No projects allowlisted. Use --project id=C:\\dev\\packfiles or config.json.");
  }

  const runtime = {
    publicBaseUrl: config.publicBaseUrl || `http://${loopbackHost(config.host)}:${config.port}`,
    allowedHosts: [...config.allowedHosts],
  };
  const auth = new BridgeAuth(config.token);
  const copilot =
    options.copilot ??
    new CopilotAdapter({
      bin: config.copilotBin,
      runner: options.runner,
      allowAllTools: config.copilotAllowAllTools,
      allowTools: config.copilotAllowTools,
      model: config.copilotModel,
    });
  const bridge = new ChatGptBridge(config, copilot, options.runner);

  const verifier: OAuthTokenVerifier = {
    verifyAccessToken: (token) => auth.verifyAccessToken(token),
  };

  function publicUrls() {
    const publicBaseUrl = runtime.publicBaseUrl.replace(/\/+$/, "");
    const resourceServerUrl = new URL(`${publicBaseUrl}/mcp`);
    const oauthMetadata: OAuthMetadata = {
      issuer: publicBaseUrl,
      authorization_endpoint: `${publicBaseUrl}/oauth/authorize`,
      token_endpoint: `${publicBaseUrl}/oauth/token`,
      registration_endpoint: `${publicBaseUrl}/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: ["ai-bridge"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    };
    return {
      publicBaseUrl,
      resourceServerUrl,
      oauthMetadata,
      resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resourceServerUrl),
    };
  }

  const mcpHandler = createMcpHandler(() => createMcpServer(bridge), {
    // ChatGPT custom connectors speak Streamable HTTP (and still list SSE).
    // Stateless 2025-era fallback covers current ChatGPT clients. Tool calls
    // return a single JSON-RPC result so ChatGPT can poll get_feature_status.
    legacy: "stateless",
    responseMode: "auto",
  });

  const fetchHandler = async (request: Request): Promise<Response> => {
    if (request.method === "OPTIONS") {
      return cors(new Response(null, { status: 204 }));
    }

    const urls = publicUrls();
    const hostError = hostHeaderValidationResponse(request, runtime.allowedHosts);
    if (hostError) return cors(hostError);
    const originError = originValidationResponse(request, [
      ...runtime.allowedHosts,
      "chatgpt.com",
      "www.chatgpt.com",
      "chat.openai.com",
      "platform.openai.com",
    ]);
    if (originError) return cors(originError);

    const discovered = oauthMetadataResponse(request, {
      oauthMetadata: urls.oauthMetadata,
      resourceServerUrl: urls.resourceServerUrl,
      scopesSupported: ["ai-bridge"],
      resourceName: "ai-bridge",
      dangerouslyAllowInsecureIssuerUrl: urls.publicBaseUrl.startsWith("http://"),
    });
    if (discovered) return cors(discovered);

    const url = new URL(request.url);
    if (url.pathname === "/health" || url.pathname === "/") {
      return cors(
        json({
          name: "ai-bridge",
          mcp: "/mcp",
          projects: config.projects.map((p) => p.id),
        }),
      );
    }

    if (url.pathname === "/oauth/register") {
      return cors(await handleRegister(request));
    }
    if (url.pathname === "/oauth/authorize") {
      return cors(await handleAuthorize(request, auth, urls.publicBaseUrl));
    }
    if (url.pathname === "/oauth/token") {
      return cors(await handleToken(request, auth));
    }

    if (isMcpPath(url.pathname)) {
      const started = Date.now();
      const authResult: AuthInfo | Response = await requireBearerAuth({
        verifier,
        resourceMetadataUrl: urls.resourceMetadataUrl,
      })(request);
      if (authResult instanceof Response) {
        await bridge.audit.write({
          at: new Date().toISOString(),
          method: request.method,
          path: url.pathname,
          ok: false,
          durationMs: Date.now() - started,
          error: "unauthorized",
        });
        return cors(authResult);
      }
      const response = await mcpHandler.fetch(request, { authInfo: authResult });
      await bridge.audit.write({
        at: new Date().toISOString(),
        method: request.method,
        path: url.pathname,
        ok: response.ok,
        durationMs: Date.now() - started,
      });
      return cors(response);
    }

    return cors(new Response("Not found", { status: 404 }));
  };

  const nodeHandler = toNodeHandler({ fetch: fetchHandler });
  const server = await listen(nodeHandler, config.host, config.port);
  const address = server.address();
  const boundPort =
    typeof address === "object" && address ? address.port : config.port;
  if (!config.publicBaseUrl) {
    runtime.publicBaseUrl = `http://${loopbackHost(config.host)}:${boundPort}`;
  }

  const setPublicBaseUrl = (url: string) => {
    const trimmed = url.replace(/\/+$/, "");
    runtime.publicBaseUrl = trimmed;
    const host = hostnameOf(trimmed);
    if (host && !runtime.allowedHosts.includes(host)) runtime.allowedHosts.push(host);
  };

  return {
    url: `http://${loopbackHost(config.host)}:${boundPort}`,
    get mcpUrl() {
      return `${runtime.publicBaseUrl.replace(/\/+$/, "")}/mcp`;
    },
    get publicBaseUrl() {
      return runtime.publicBaseUrl;
    },
    token: config.token,
    bridge,
    setPublicBaseUrl,
    close: async () => {
      await mcpHandler.close();
      await closeServer(server);
    },
  };
}

function listen(
  handler: ReturnType<typeof toNodeHandler>,
  host: string,
  port: number,
): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      void handler(req, res);
    });
    server.on("error", reject);
    server.listen(port, host, () => resolve(server));
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

async function handleRegister(request: Request): Promise<Response> {
  if (request.method !== "POST") return methodNotAllowed("POST");
  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  const clientId = `chatgpt-${Date.now()}`;
  const redirectUris = Array.isArray(body.redirect_uris)
    ? body.redirect_uris.filter((value): value is string => typeof value === "string")
    : [];
  return json(
    {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      token_endpoint_auth_method: "none",
      grant_types: body.grant_types ?? ["authorization_code"],
      response_types: body.response_types ?? ["code"],
      redirect_uris: redirectUris,
      client_name: body.client_name ?? "ChatGPT",
      code_challenge_methods: ["S256"],
    },
    201,
  );
}

async function handleAuthorize(
  request: Request,
  auth: BridgeAuth,
  issuer: string,
): Promise<Response> {
  const url = new URL(request.url);
  const params = request.method === "POST" ? await formParams(request, url) : url.searchParams;
  const redirectUri = params.get("redirect_uri") ?? "";
  const clientId = params.get("client_id") ?? "chatgpt";
  const state = params.get("state") ?? "";
  const challenge = params.get("code_challenge") ?? "";
  const method = params.get("code_challenge_method") ?? "S256";
  const resource = params.get("resource") ?? undefined;

  const hidden = {
    redirect_uri: redirectUri,
    client_id: clientId,
    state,
    code_challenge: challenge,
    code_challenge_method: method,
    resource: resource ?? "",
  };

  if (request.method === "GET") {
    return html(authorizePage(undefined, hidden));
  }
  if (request.method !== "POST") return methodNotAllowed("GET, POST");

  if (!isAllowedRedirect(redirectUri)) {
    return html(authorizePage("redirect_uri is not allowed", hidden), 400);
  }
  if (method !== "S256" || !challenge) {
    return html(authorizePage("PKCE S256 is required", hidden), 400);
  }
  const token = params.get("token") ?? "";
  if (!auth.authorizeWithPassword(token)) {
    return html(authorizePage("Token did not match AI_BRIDGE_TOKEN", hidden), 401);
  }
  const code = auth.createAuthorizationCode({
    clientId,
    redirectUri,
    codeChallenge: challenge,
    resource,
  });
  const next = new URL(redirectUri);
  next.searchParams.set("code", code);
  if (state) next.searchParams.set("state", state);
  next.searchParams.set("iss", issuer);
  return new Response(null, { status: 302, headers: { Location: next.toString() } });
}

async function handleToken(request: Request, auth: BridgeAuth): Promise<Response> {
  if (request.method !== "POST") return methodNotAllowed("POST");
  const params = await readTokenParams(request);
  try {
    const issued = auth.exchangeCode({
      code: params.get("code") ?? "",
      redirectUri: params.get("redirect_uri") ?? "",
      codeVerifier: params.get("code_verifier") ?? "",
      clientId: params.get("client_id") || undefined,
    });
    return json({
      access_token: issued.token,
      token_type: "Bearer",
      expires_in: Math.max(1, issued.expiresAt - Math.floor(Date.now() / 1000)),
      scope: "ai-bridge",
    });
  } catch {
    return json({ error: "invalid_grant" }, 400);
  }
}

async function formParams(request: Request, url: URL): Promise<URLSearchParams> {
  const merged = new URLSearchParams(url.searchParams);
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const body = new URLSearchParams(await request.text());
    for (const [key, value] of body) merged.set(key, value);
  }
  return merged;
}

async function readTokenParams(request: Request): Promise<URLSearchParams> {
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    const body = (await request.json()) as Record<string, string>;
    return new URLSearchParams(Object.entries(body).map(([k, v]) => [k, String(v)]));
  }
  return new URLSearchParams(await request.text());
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function html(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function methodNotAllowed(allow: string): Response {
  return new Response("Method not allowed", { status: 405, headers: { Allow: allow } });
}

function cors(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set(
    "Access-Control-Allow-Headers",
    "Authorization, Content-Type, Accept, mcp-session-id, Last-Event-ID, MCP-Protocol-Version",
  );
  headers.set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  headers.set("Access-Control-Expose-Headers", "mcp-session-id, WWW-Authenticate");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function loopbackHost(host: string): string {
  return host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
}

function isMcpPath(pathname: string): boolean {
  return (
    pathname === "/mcp" ||
    pathname.startsWith("/mcp/") ||
    pathname === "/sse" ||
    pathname.startsWith("/sse/")
  );
}

export { parseBearer };
