import { ServiceError } from "../errors.ts";

export type AuthRole = "admin" | "user";

export interface AuthUser {
  /** Canonical AgentHUB account id once resolved through HubService (raw platform id from PlatformAuthClient). */
  id: number;
  username: string;
  email: string | null;
  role: AuthRole;
  /** Identity provider this account authenticated through (absent for legacy/internal actors). */
  providerId?: string | null;
  /** User id inside that provider. */
  providerUserId?: string | null;
  /** Raw role reported by the provider (may differ from the effective AgentHUB role). */
  providerRole?: AuthRole | null;
}

export interface PlatformLoginResult {
  user: AuthUser;
  accessToken: string;
  refreshToken?: string;
}

export interface PlatformAuthConfig {
  configured: boolean;
  registerMode?: string;
  oidc?: unknown;
}

interface PlatformAuthClientOptions {
  fetchImpl?: typeof fetch;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Server-side client for the Agent platform identity service
 * (sandbox-platform `/api/v1/auth/*`). AgentHUB never stores plaintext
 * passwords; it forwards them once to the platform and keeps only its own
 * signed session id in an HttpOnly cookie.
 */
export class PlatformAuthClient {
  readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(baseUrl: string, options: PlatformAuthClientOptions = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async request(path: string, init: RequestInit = {}): Promise<{ status: number; body: unknown }> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        ...init,
        headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
        signal: init.signal ?? AbortSignal.timeout(8000),
      });
    } catch (error) {
      throw new ServiceError(502, `Agent 平台认证服务暂时不可用：${error instanceof Error ? error.message : String(error)}`, {
        code: "platform_unreachable",
      });
    }
    const text = await response.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text || null;
    }
    return { status: response.status, body };
  }

  async getConfig(): Promise<PlatformAuthConfig> {
    try {
      const { status, body } = await this.request("/api/v1/auth/config", { method: "GET" });
      if (status >= 400 || !isRecord(body)) return { configured: true };
      return {
        configured: true,
        ...(typeof body.registerMode === "string" ? { registerMode: body.registerMode } : {}),
        ...(body.oidc !== undefined ? { oidc: body.oidc } : {}),
      };
    } catch {
      return { configured: true };
    }
  }

  async login(username: string, password: string): Promise<PlatformLoginResult> {
    const { status, body } = await this.request("/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    });
    if (status >= 400) {
      const record = isRecord(body) ? body : {};
      const message =
        (typeof record.message === "string" && record.message) ||
        (typeof record.error === "string" && record.error) ||
        "用户名或密码错误";
      if (status === 401 || status === 403 || status === 400) {
        throw new ServiceError(401, message, { code: "bad_credentials" });
      }
      if (status === 429) throw new ServiceError(429, message || "登录尝试过于频繁", { code: "rate_limited" });
      throw new ServiceError(502, `Agent 平台登录失败：${message}`, { code: "platform_error" });
    }
    if (!isRecord(body) || !isRecord(body.user) || typeof body.user.id !== "number" || typeof body.user.username !== "string") {
      throw new ServiceError(502, "Agent 平台返回了无法识别的登录响应", { code: "platform_invalid" });
    }
    const rawUser = body.user;
    const userId = rawUser.id;
    const displayName = rawUser.username;
    if (typeof userId !== "number" || typeof displayName !== "string") {
      throw new ServiceError(502, "Agent 平台返回了无法识别的用户信息", { code: "platform_invalid" });
    }
    if (typeof rawUser.status === "string" && rawUser.status !== "active") {
      throw new ServiceError(403, "该账号当前不可用，请联系平台管理员", { code: "account_inactive" });
    }
    const user: AuthUser = {
      id: userId,
      username: displayName,
      email: typeof rawUser.email === "string" ? rawUser.email : null,
      role: rawUser.role === "admin" ? "admin" : "user",
    };
    return {
      user,
      accessToken: typeof body.accessToken === "string" ? body.accessToken : "",
      ...(typeof body.refreshToken === "string" ? { refreshToken: body.refreshToken } : {}),
    };
  }

  /** Validate a long-lived platform API key (`sk_...`) via `/api/v1/auth/me`. */
  async resolveApiKey(apiKey: string): Promise<AuthUser> {
    const key = apiKey.trim();
    if (!key) throw new ServiceError(400, "缺少平台 API Key");
    const { status, body } = await this.request("/api/v1/auth/me", {
      method: "GET",
      headers: { "X-API-Key": key },
    });
    if (status === 401 || status === 403) {
      throw new ServiceError(401, "Agent 平台 API Key 无效或账号已停用", { code: "bad_credentials" });
    }
    if (status >= 400) {
      throw new ServiceError(502, `Agent 平台 API Key 校验失败（HTTP ${status}）`, { code: "platform_error" });
    }
    const record = isRecord(body) && isRecord(body.user) ? body.user : isRecord(body) ? body : null;
    if (!record || typeof record.id !== "number" || typeof record.username !== "string") {
      throw new ServiceError(502, "Agent 平台返回了无法识别的用户信息", { code: "platform_invalid" });
    }
    if (typeof record.status === "string" && record.status !== "active") {
      throw new ServiceError(403, "该账号当前不可用，请联系平台管理员", { code: "account_inactive" });
    }
    return {
      id: record.id,
      username: record.username,
      email: typeof record.email === "string" ? record.email : null,
      role: record.role === "admin" ? "admin" : "user",
    };
  }

  async logout(refreshToken: string | undefined): Promise<void> {
    if (!refreshToken) return;
    try {
      await this.request("/api/v1/auth/logout", {
        method: "POST",
        body: JSON.stringify({ refreshToken }),
      });
    } catch {
      // local session is cleared regardless of platform reachability
    }
  }
}
