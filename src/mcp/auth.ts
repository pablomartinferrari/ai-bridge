import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { OAuthError, OAuthErrorCode, type AuthInfo } from "@modelcontextprotocol/server";

export interface IssuedToken {
  token: string;
  clientId: string;
  expiresAt: number;
}

export interface AuthCode {
  code: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  resource?: string;
  expiresAt: number;
}

export class BridgeAuth {
  private readonly codes = new Map<string, AuthCode>();
  private readonly accessTokens = new Map<string, IssuedToken>();

  constructor(private readonly staticToken: string) {
    if (!staticToken) {
      throw new Error("AI_BRIDGE_TOKEN is required");
    }
  }

  get staticBearer(): string {
    return this.staticToken;
  }

  verify(token: string): AuthInfo | undefined {
    if (!token) return undefined;
    if (safeEqual(token, this.staticToken)) {
      return {
        token,
        clientId: "ai-bridge-static",
        scopes: ["ai-bridge"],
        expiresAt: Math.floor(Date.now() / 1000) + 365 * 24 * 3600,
      };
    }
    const issued = this.accessTokens.get(token);
    if (!issued) return undefined;
    if (issued.expiresAt < Math.floor(Date.now() / 1000)) {
      this.accessTokens.delete(token);
      return undefined;
    }
    return {
      token,
      clientId: issued.clientId,
      scopes: ["ai-bridge"],
      expiresAt: issued.expiresAt,
    };
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const info = this.verify(token);
    if (!info) {
      throw new OAuthError(OAuthErrorCode.InvalidToken, "Invalid access token");
    }
    return info;
  }

  createAuthorizationCode(input: {
    clientId: string;
    redirectUri: string;
    codeChallenge: string;
    resource?: string;
  }): string {
    const code = randomBytes(24).toString("hex");
    this.codes.set(code, {
      code,
      clientId: input.clientId,
      redirectUri: input.redirectUri,
      codeChallenge: input.codeChallenge,
      resource: input.resource,
      expiresAt: Date.now() + 10 * 60 * 1000,
    });
    return code;
  }

  exchangeCode(input: {
    code: string;
    redirectUri: string;
    codeVerifier: string;
    clientId?: string;
  }): IssuedToken {
    const saved = this.codes.get(input.code);
    this.codes.delete(input.code);
    if (!saved || saved.expiresAt < Date.now()) {
      throw new Error("invalid_grant");
    }
    if (saved.redirectUri !== input.redirectUri) {
      throw new Error("invalid_grant");
    }
    if (input.clientId && saved.clientId !== input.clientId) {
      throw new Error("invalid_client");
    }
    const challenge = base64Url(createHash("sha256").update(input.codeVerifier).digest());
    if (!safeEqual(challenge, saved.codeChallenge)) {
      throw new Error("invalid_grant");
    }
    const token = `at_${randomBytes(24).toString("hex")}`;
    const issued: IssuedToken = {
      token,
      clientId: saved.clientId,
      expiresAt: Math.floor(Date.now() / 1000) + 24 * 3600,
    };
    this.accessTokens.set(token, issued);
    return issued;
  }

  authorizeWithPassword(password: string): boolean {
    return safeEqual(password, this.staticToken);
  }
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) {
    timingSafeEqual(left, Buffer.alloc(left.length));
    return false;
  }
  return timingSafeEqual(left, right);
}

export function parseBearer(header: string | null | undefined): string | undefined {
  if (!header) return undefined;
  const match = header.match(/^Bearer\s+(\S+)/i);
  return match?.[1];
}

function base64Url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function isAllowedRedirect(uri: string): boolean {
  try {
    const url = new URL(uri);
    if (url.protocol === "https:") return true;
    if (url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1")) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}
