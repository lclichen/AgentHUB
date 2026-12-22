import { createHash, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { ServiceError } from "../errors.ts";
import { ArtifactStore, draftDigest, draftToZip } from "../storage/artifacts.ts";
import { ApkgArtifactStore } from "../storage/apkg-artifacts.ts";
import {
  HubStore,
  type AuditRow,
  type ConnectionRow,
  type FixProposalRow,
  type ImportRow,
  type PackageRow,
  type PackageType,
  type ReviewRow,
  type ReviewStatus,
  type RunEventRow,
  type RunRow,
  type TestResultRow,
  type TestSuiteRow,
  type VersionRow,
} from "../storage/store.ts";
import { SecretVault, secretHint } from "../vault/secrets.ts";
import { FakeConnector } from "../connectors/fake.ts";
import { PiWebConnector } from "../connectors/piweb.ts";
import type {
  AgentConnector,
  ConnectorConfig,
  ConnectorRunResult,
  HubEvent,
  RunPurpose,
} from "../connectors/types.ts";
import {
  importDirectory,
  importZipBuffer,
  type ImportDirectoryOptions,
  type ImportFormat,
  type ImportResult,
} from "../importer/index.ts";
import { normalizeBundlePath } from "../importer/paths.ts";
import { normalizeBundleName, normalizeTags } from "../importer/normalize.ts";
import { AGENT_CATEGORIES, categoryById, defaultIconForCategory, inferCategory, isKnownCategory } from "../categories.ts";
import { PlatformAuthClient, type AuthUser } from "../auth/platform-auth.ts";
import {
  findAuthProvider,
  requireAuthProvider,
  resolveAuthProviders,
  type AuthProvider,
  type AuthProviderConfig,
} from "../auth/providers.ts";
import { resolveShareOrigins } from "../mcp/share-fetch.ts";
import {
  BinaryApkgBackend,
  apkgOptionsToJson,
  isApkgBytes,
  normalizeApkgOptions,
  readApkgHeader,
  sha256Hex,
  type ApkgBackend,
  type ApkgHeader,
  type NormalizedApkgOptions,
} from "../apkg/apkg.ts";
import { loadBundleFromDirectory, validateBundleDraft, type BundleValidationReport } from "../validators/bundle.ts";
import { parseTestSpec, type TestSpec } from "../test-spec.ts";
import { runTestSuite, type TestCaseResult, type TestSuiteResult } from "../tests/runner.ts";
import { writeBundleDraft } from "../importer/write.ts";

export interface HubServiceOptions {
  dataDir: string;
  masterKey?: string;
  /** Restrict HTTP directory imports to roots below these directories. Empty = reject all directory paths. */
  allowedImportRoots?: string[];
  connectorFactory?: (config: ConnectorConfig) => AgentConnector;
  allowFakeConnector?: boolean;
  /** Directory of built-in seed bundles (defaults to the repository `seeds/` directory). */
  builtinSeedsDir?: string;
  /** Agent platform base URL used for identity login (defaults to AGENTHUB_PLATFORM_URL or http://127.0.0.1:3000). */
  platformUrl?: string;
  /** Public platform URL shown in the login UI (defaults to AGENTHUB_PLATFORM_PUBLIC_URL). */
  platformPublicUrl?: string;
  /** Local development escape hatch: treat every request as the local admin (defaults to AGENTHUB_AUTH_DISABLED). */
  authDisabled?: boolean;
  sessionTtlMs?: number;
  /** Explicit multi-platform identity providers (defaults to env or legacy single platform). */
  authProviders?: AuthProviderConfig[];
  /** Allowed WebUI origins for share_file URLs (defaults to AGENTHUB_SHARE_ORIGINS). */
  shareOrigins?: string[];
  /** Delete audit events older than N days on startup (defaults to AGENTHUB_AUDIT_RETENTION_DAYS; 0/empty = keep forever). */
  auditRetentionDays?: number;
  /** Override the apkg-publisher backend (tests / custom deployments). */
  apkgBackend?: ApkgBackend;
  apkgBinPath?: string;
  apkgRecipientPath?: string;
  apkgCustomer?: string;
  apkgToolPath?: string;
  apkgTimeoutMs?: number;
}

export interface ConnectionInput {
  name?: unknown;
  kind?: unknown;
  baseUrl?: unknown;
  apiKey?: unknown;
  clearApiKey?: unknown;
  defaultProjectId?: unknown;
  defaultMode?: unknown;
  purposes?: unknown;
  limits?: unknown;
  enabled?: unknown;
}

const CONNECTION_PURPOSES = new Set(["assistant", "validate", "fix", "runtime-test", "invoke"]);
const RUN_PURPOSES = new Set<RunPurpose>(["invoke", "assistant", "runtime-test", "fix"]);

const JSON_CLIP = 200_000;

function nowIso(): string {
  return new Date().toISOString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith(sep) && !rel.includes(`..${sep}`));
}

function normalizeBaseUrl(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) throw new ServiceError(400, "baseUrl is required");
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new ServiceError(400, "baseUrl must be a valid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new ServiceError(400, "baseUrl must use http or https");
  if (parsed.username || parsed.password) throw new ServiceError(400, "baseUrl must not contain credentials");
  if (parsed.search || parsed.hash) throw new ServiceError(400, "baseUrl must not contain query or hash");
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

function normalizePurposes(raw: unknown, fallback = ["invoke", "assistant", "runtime-test", "fix", "validate"]): string[] {
  if (raw === undefined) return fallback;
  if (!Array.isArray(raw) || raw.some((item) => typeof item !== "string" || !CONNECTION_PURPOSES.has(item))) {
    throw new ServiceError(400, `purposes must be an array of: ${[...CONNECTION_PURPOSES].join(", ")}`);
  }
  return [...new Set(raw as string[])];
}

function normalizeLimits(raw: unknown, existing: Record<string, unknown> = {}): Record<string, unknown> {
  if (raw === undefined) return existing;
  if (!isRecord(raw)) throw new ServiceError(400, "limits must be an object");
  const next: Record<string, unknown> = { ...existing, ...raw };
  if (next.timeoutMs !== undefined && (typeof next.timeoutMs !== "number" || next.timeoutMs < 1000 || next.timeoutMs > 3_600_000)) {
    throw new ServiceError(400, "limits.timeoutMs must be a number between 1000 and 3600000");
  }
  if (
    next.maxConcurrentRuns !== undefined &&
    (typeof next.maxConcurrentRuns !== "number" || !Number.isInteger(next.maxConcurrentRuns) || next.maxConcurrentRuns < 1)
  ) {
    throw new ServiceError(400, "limits.maxConcurrentRuns must be a positive integer");
  }
  return next;
}

function bumpPatch(version: string): string | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version.trim());
  if (!match) return null;
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

function versionRank(version: string): number[] {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : [-1, -1, -1];
}

function compareVersions(a: string, b: string): number {
  const ra = versionRank(a);
  const rb = versionRank(b);
  for (let index = 0; index < 3; index += 1) {
    if (ra[index] !== rb[index]) return ra[index] < rb[index] ? -1 : 1;
  }
  if (ra[0] === -1) return a.localeCompare(b);
  return 0;
}

function scoreQuery(query: string | undefined, fields: Array<{ text: string; weight: number }>): number {
  const q = (query ?? "").trim().toLowerCase();
  if (!q) return 0;
  const tokens = q.split(/\s+/).filter(Boolean);
  const normalized = fields
    .map((field) => ({ text: field.text.toLowerCase(), weight: field.weight }))
    .filter((field) => field.text.length > 0);
  const haystack = normalized.map((field) => field.text).join(" ");
  let total = 0;
  for (const token of tokens) {
    let tokenScore = 0;
    for (const field of normalized) {
      if (field.text === token) tokenScore = Math.max(tokenScore, field.weight * 3);
      else if (field.text.includes(token)) tokenScore = Math.max(tokenScore, field.weight);
    }
    if (tokenScore === 0 && /[\u0080-\uffff]/.test(token)) {
      // CJK phrases without spaces: allow bigram overlap only for non-ASCII tokens.
      const chars = [...token].filter((ch) => ch.trim() !== "");
      let bigramHits = 0;
      for (let index = 0; index < chars.length - 1; index += 1) {
        if (haystack.includes(chars[index] + chars[index + 1])) bigramHits += 1;
      }
      if (bigramHits > 0) tokenScore = Math.max(1, bigramHits);
    }
    if (tokenScore === 0) return 0;
    total += tokenScore;
  }
  return total;
}

function latestVersion(rows: VersionRow[]): VersionRow | null {
  if (rows.length === 0) return null;
  const published = rows.filter((row) => row.status === "published");
  const pool = published.length > 0 ? published : rows;
  return [...pool].sort((a, b) => compareVersions(b.version, a.version))[0] ?? null;
}

function textOf(content: string | Uint8Array): string {
  return typeof content === "string" ? content : Buffer.from(content).toString("utf8");
}

function isProbablyText(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
  return !sample.includes(0);
}

function clip(text: string, max = 20_000): string {
  return text.length > max ? `${text.slice(0, max)}\n…[truncated ${text.length - max} chars]` : text;
}

function extractJsonObject(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = (fenced ? fenced[1] : text).trim();
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(candidate.slice(start, end + 1));
    throw new Error("no JSON object found in agent response");
  }
}

function badRequest(message: string, details?: unknown): ServiceError {
  return new ServiceError(400, message, { code: "bad_request", ...(details !== undefined ? { details } : {}) });
}

export class HubService {
  readonly dataDir: string;
  readonly store: HubStore;
  readonly artifacts: ArtifactStore;
  readonly stagingRoot: string;
  private readonly vault: SecretVault | null;
  private readonly allowedImportRoots: string[];
  private readonly connectorFactory: (config: ConnectorConfig) => AgentConnector;
  private readonly runEmitters = new Map<string, EventEmitter>();
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly runCompletions = new Map<string, Promise<void>>();
  private readonly builtinSeedsDir: string;
  readonly authProviders: AuthProvider[];
  private readonly authClients = new Map<string, PlatformAuthClient>();
  private readonly authDisabled: boolean;
  private readonly sessionTtlMs: number;
  private authConfigCache: { at: number; value: Record<string, unknown> } | null = null;
  private readonly platformApiKeyCache = new Map<string, { at: number; user: AuthUser }>();
  readonly apkgArtifacts: ApkgArtifactStore;
  readonly shareOrigins: string[];
  private readonly auditRetentionDays: number;
  private readonly apkg: ApkgBackend;

  constructor(options: HubServiceOptions) {
    this.dataDir = options.dataDir;
    this.fakeAllowed = Boolean(options.allowFakeConnector);
    this.builtinSeedsDir = options.builtinSeedsDir ?? fileURLToPath(new URL("../../seeds/", import.meta.url));
    this.authProviders = resolveAuthProviders({
      authProviders: options.authProviders,
      platformUrl: options.platformUrl,
      platformPublicUrl: options.platformPublicUrl,
    });
    for (const provider of this.authProviders) {
      this.authClients.set(provider.id, new PlatformAuthClient(provider.platformUrl));
    }
    this.authDisabled =
      options.authDisabled ??
      ["1", "true", "yes", "on"].includes((process.env.AGENTHUB_AUTH_DISABLED ?? "").toLowerCase());
    this.sessionTtlMs = options.sessionTtlMs ?? 7 * 24 * 60 * 60 * 1000;
    mkdirSync(this.dataDir, { recursive: true });
    this.stagingRoot = join(this.dataDir, "staging");
    mkdirSync(this.stagingRoot, { recursive: true });
    this.store = new HubStore(join(this.dataDir, "agenthub.db"));
    const retentionRaw = options.auditRetentionDays ?? Number(process.env.AGENTHUB_AUDIT_RETENTION_DAYS ?? 0);
    this.auditRetentionDays = Number.isFinite(retentionRaw) && retentionRaw > 0 ? Math.floor(retentionRaw) : 0;
    if (this.auditRetentionDays > 0) {
      const pruned = this.store.pruneAudit(
        new Date(Date.now() - this.auditRetentionDays * 24 * 60 * 60 * 1000).toISOString(),
      );
      if (pruned > 0) console.log(`[agenthub] pruned ${pruned} audit event(s) older than ${this.auditRetentionDays} day(s)`);
    }
    this.artifacts = new ArtifactStore(this.dataDir);
    this.apkgArtifacts = new ApkgArtifactStore(this.dataDir);
    this.shareOrigins = resolveShareOrigins(options.shareOrigins);
    this.apkg =
      options.apkgBackend ??
      new BinaryApkgBackend({
        dataDir: this.dataDir,
        binPath: options.apkgBinPath,
        recipientPath: options.apkgRecipientPath,
        customer: options.apkgCustomer,
        apkgToolPath: options.apkgToolPath,
        timeoutMs: options.apkgTimeoutMs,
      });
    const masterKey = options.masterKey ?? process.env.AGENTHUB_MASTER_KEY ?? "";
    this.vault = masterKey ? new SecretVault(masterKey) : null;
    this.allowedImportRoots = (options.allowedImportRoots ?? []).map((root) => {
      try {
        return realpathSync(root);
      } catch {
        return root;
      }
    });
    this.connectorFactory =
      options.connectorFactory ??
      ((config) => {
        if (config.kind === "pi-web") return new PiWebConnector(config);
        if (config.kind === "fake" && options.allowFakeConnector) return new FakeConnector({ config });
        throw new ServiceError(400, `unsupported connector kind: ${config.kind}`);
      });
  }

  close(): void {
    for (const controller of this.activeControllers.values()) controller.abort();
    this.activeControllers.clear();
    this.store.close();
  }

  // ---------------------------------------------------------------- auth

  private hashSessionId(sid: string): string {
    return createHash("sha256").update(sid).digest("hex");
  }

  localAdminUser(): AuthUser {
    return {
      id: -1,
      username: "local",
      email: null,
      role: "admin",
      providerId: "local",
      providerUserId: "local",
      providerRole: "admin",
    };
  }

  serviceAdminUser(): AuthUser {
    return {
      id: -1,
      username: "service",
      email: null,
      role: "admin",
      providerId: "service",
      providerUserId: "service",
      providerRole: "admin",
    };
  }

  /** Resolve our own session cookie to a user (identity is verified by the identity platform at login). */
  authenticateSession(sid: string | null | undefined): AuthUser | null {
    if (this.authDisabled) return this.localAdminUser();
    if (!sid) return null;
    const row = this.store.getSession(this.hashSessionId(sid));
    if (!row) return null;
    return {
      id: row.userId,
      username: row.username,
      email: row.email,
      role: row.role === "admin" ? "admin" : "user",
      providerId: row.providerId ?? "default",
      providerUserId: row.externalUserId,
      providerRole: row.providerRole === "admin" ? "admin" : row.providerRole === "user" ? "user" : null,
    };
  }

  async getAuthConfig(): Promise<Record<string, unknown>> {
    if (this.authConfigCache && Date.now() - this.authConfigCache.at < 30_000) return this.authConfigCache.value;
    const providers = this.authDisabled
      ? []
      : await Promise.all(
          this.authProviders.map(async (provider) => {
            const client = this.authClients.get(provider.id)!;
            const config = await client.getConfig();
            return {
              id: provider.id,
              label: provider.label,
              ...(provider.publicUrl ? { publicUrl: provider.publicUrl } : {}),
              configured: Boolean(config.configured),
              ...(config.registerMode ? { registerMode: config.registerMode } : {}),
              ...(config.oidc !== undefined ? { oidc: config.oidc } : {}),
            };
          }),
        );
    const primary = providers[0];
    const value: Record<string, unknown> = {
      authDisabled: this.authDisabled,
      platformConfigured: this.authDisabled ? false : Boolean(primary?.configured),
      ...(primary?.publicUrl ? { platformPublicUrl: primary.publicUrl } : {}),
      ...(primary?.registerMode ? { registerMode: primary.registerMode } : {}),
      ...(primary?.oidc !== undefined ? { oidc: primary.oidc } : {}),
      providers,
      ...(providers.length > 0 ? { defaultProviderId: providers[0].id } : {}),
    };
    this.authConfigCache = { at: Date.now(), value };
    return value;
  }

  /** Resolve a provider for login/exchange, including the single-provider shorthand. */
  resolveAuthProvider(providerId?: string | null): AuthProvider {
    if (this.authDisabled) throw new ServiceError(400, "当前为本地开发模式，无需登录", { code: "auth_disabled" });
    return requireAuthProvider(this.authProviders, providerId);
  }

  private authClientFor(provider: AuthProvider): PlatformAuthClient {
    const client = this.authClients.get(provider.id);
    if (!client) throw new ServiceError(400, `未知的身份平台：${provider.id}`, { code: "unknown_provider" });
    return client;
  }

  /** Map a verified provider user onto a canonical account and effective AgentHUB role. */
  private userFromProvider(provider: AuthProvider, platformUser: AuthUser): AuthUser {
    const providerRole: "admin" | "user" = platformUser.role === "admin" ? "admin" : "user";
    const resolved = this.store.resolveExternalIdentity({
      providerId: provider.id,
      externalUserId: String(platformUser.id),
      username: platformUser.username,
      email: platformUser.email,
      providerRole,
    });
    const effectiveRole: "admin" | "user" = providerRole === "admin" && provider.trustedAdmins ? "admin" : "user";
    return {
      id: resolved.accountId,
      username: platformUser.username,
      email: platformUser.email,
      role: effectiveRole,
      providerId: provider.id,
      providerUserId: String(platformUser.id),
      providerRole,
    };
  }

  private issuePlatformSession(
    provider: AuthProvider,
    user: AuthUser,
    detail: Record<string, unknown>,
  ): { user: AuthUser; sid: string; expiresAt: string } {
    this.store.pruneSessions();
    const sid = randomBytes(32).toString("base64url");
    const now = Date.now();
    const expiresAt = new Date(now + this.sessionTtlMs).toISOString();
    this.store.createSession({
      sidHash: this.hashSessionId(sid),
      userId: user.id,
      username: user.username,
      role: user.role,
      email: user.email,
      providerId: user.providerId ?? provider.id,
      externalUserId: user.providerUserId ?? null,
      providerRole: user.providerRole ?? null,
      expiresAt,
    });
    this.store.recordAudit({
      actor: user.username,
      action: "auth.login.succeeded",
      targetType: "user",
      targetId: String(user.id),
      detail: { platform: true, provider: provider.id, providerUserId: user.providerUserId ?? null, ...detail },
    });
    return { user, sid, expiresAt };
  }

  async loginWithPlatform(
    username: string,
    password: string,
    providerId?: string | null,
  ): Promise<{ user: AuthUser; sid: string; expiresAt: string }> {
    if (this.authDisabled) throw new ServiceError(400, "当前为本地开发模式，无需登录", { code: "auth_disabled" });
    const name = username.trim();
    if (!name || !password) throw new ServiceError(400, "用户名和密码不能为空");
    const provider = this.resolveAuthProvider(providerId);
    const result = await this.authClientFor(provider).login(name, password);
    const user = this.userFromProvider(provider, result.user);
    return this.issuePlatformSession(provider, user, { via: "password" });
  }

  /** BFF / SSO bridge: exchange a verified identity-platform API key for an AgentHUB session. */
  async exchangePlatformApiKey(
    apiKey: string,
    providerId?: string | null,
  ): Promise<{ user: AuthUser; sid: string; expiresAt: string }> {
    if (this.authDisabled) throw new ServiceError(400, "当前为本地开发模式，无需登录", { code: "auth_disabled" });
    if (typeof apiKey !== "string" || !apiKey.trim()) throw new ServiceError(400, "缺少平台 API Key");
    const provider = this.resolveAuthProvider(providerId);
    const platformUser = await this.authClientFor(provider).resolveApiKey(apiKey.trim());
    const user = this.userFromProvider(provider, platformUser);
    return this.issuePlatformSession(provider, user, { via: "platform_api_key" });
  }

  /** Verify a platform API key per-call for HTTP MCP clients (no AgentHUB session created). */
  async authenticatePlatformApiKey(
    apiKey: string,
    providerId?: string | null,
  ): Promise<AuthUser> {
    if (this.authDisabled) return this.localAdminUser();
    const key = apiKey.trim();
    if (!key) throw new ServiceError(401, "缺少平台 API Key", { code: "unauthorized" });
    const provider = this.resolveAuthProvider(providerId);
    const cacheKey = createHash("sha256").update(`${provider.id}\0${key}`).digest("hex");
    const cached = this.platformApiKeyCache.get(cacheKey);
    if (cached && Date.now() - cached.at < 30_000) return cached.user;
    if (this.platformApiKeyCache.size > 2000) {
      for (const [entryKey, entry] of this.platformApiKeyCache) {
        if (Date.now() - entry.at >= 30_000) this.platformApiKeyCache.delete(entryKey);
      }
    }
    try {
      const platformUser = await this.authClientFor(provider).resolveApiKey(key);
      const user = this.userFromProvider(provider, platformUser);
      this.platformApiKeyCache.set(cacheKey, { at: Date.now(), user });
      return user;
    } catch (error) {
      if (error instanceof ServiceError) throw error;
      throw new ServiceError(401, "平台 API Key 校验失败", { code: "unauthorized" });
    }
  }

  /** Attach an additional provider identity (verified with password or API key) to the current account. */
  async linkPlatformIdentity(
    user: AuthUser | null | undefined,
    input: {
      providerId?: string | null;
      username?: string;
      password?: string;
      apiKey?: string;
    },
  ): Promise<{ identities: Array<Record<string, unknown>>; linked: string; providerId: string }> {
    const account = this.requireUser(user);
    if (account.id <= 0) throw new ServiceError(400, "当前身份不支持绑定平台账号", { code: "bad_request" });
    if (this.authDisabled) throw new ServiceError(400, "当前为本地开发模式，无需绑定账号", { code: "auth_disabled" });
    if (!isRecord(input)) throw new ServiceError(400, "请求内容必须是 JSON 对象");
    const provider = this.resolveAuthProvider(typeof input.providerId === "string" ? input.providerId : undefined);
    let platformUser: AuthUser;
    if (typeof input.apiKey === "string" && input.apiKey.trim()) {
      platformUser = await this.authClientFor(provider).resolveApiKey(input.apiKey.trim());
    } else if (typeof input.username === "string" && input.username.trim() && typeof input.password === "string" && input.password) {
      platformUser = (await this.authClientFor(provider).login(input.username.trim(), input.password)).user;
    } else {
      throw new ServiceError(400, "请提供用户名密码或平台 API Key", { code: "bad_request" });
    }
    const providerRole: "admin" | "user" = platformUser.role === "admin" ? "admin" : "user";
    const result = this.store.linkExternalIdentity(account.id, {
      providerId: provider.id,
      externalUserId: String(platformUser.id),
      username: platformUser.username,
      email: platformUser.email,
      providerRole,
    });
    if (result === "conflict") {
      throw new ServiceError(409, "该平台账号已绑定到其他 AgentHUB 用户", { code: "identity_conflict" });
    }
    this.store.recordAudit({
      actor: account.username,
      action: "auth.identity.linked",
      targetType: "user",
      targetId: String(account.id),
      detail: { provider: provider.id, providerUserId: String(platformUser.id), result },
    });
    return { identities: this.listUserIdentities(account), linked: result, providerId: provider.id };
  }

  listUserIdentities(user: AuthUser | null | undefined): Array<Record<string, unknown>> {
    const account = this.requireUser(user);
    return this.store.listExternalIdentities(account.id).map((identity) => ({
      providerId: identity.providerId,
      providerLabel: findAuthProvider(this.authProviders, identity.providerId)?.label ?? identity.providerId,
      providerUserId: identity.externalUserId,
      username: identity.username,
      email: identity.email,
      providerRole: identity.providerRole,
      createdAt: identity.createdAt,
      updatedAt: identity.updatedAt,
    }));
  }

  unlinkUserIdentity(user: AuthUser | null | undefined, providerId: string): { ok: true; identities: Array<Record<string, unknown>> } {
    const account = this.requireUser(user);
    const current = this.store.listExternalIdentities(account.id);
    if (current.length <= 1) {
      throw new ServiceError(409, "至少保留一个绑定的平台账号", { code: "last_identity" });
    }
    const deleted = this.store.unlinkExternalIdentity(account.id, providerId.trim().toLowerCase());
    if (!deleted) throw new ServiceError(404, "未找到该平台绑定", { code: "not_found" });
    this.store.recordAudit({
      actor: account.username,
      action: "auth.identity.unlinked",
      targetType: "user",
      targetId: String(account.id),
      detail: { provider: providerId },
    });
    return { ok: true, identities: this.listUserIdentities(account) };
  }

  createAccessToken(user: AuthUser | null | undefined, input: { name?: unknown; expiresInDays?: unknown } = {}): {
    token: string;
    accessToken: Record<string, unknown>;
  } {
    const account = this.requireUser(user);
    if (account.id <= 0) throw new ServiceError(400, "当前身份不支持创建访问令牌", { code: "bad_request" });
    const name = typeof input.name === "string" && input.name.trim() ? input.name.trim().slice(0, 80) : "AgentHUB 发布令牌";
    let expiresAt: string | null = null;
    if (input.expiresInDays !== undefined && input.expiresInDays !== null) {
      const days = Number(input.expiresInDays);
      if (!Number.isFinite(days) || days <= 0 || days > 3650) {
        throw new ServiceError(400, "expiresInDays 必须是 1 到 3650 的数字", { code: "bad_request" });
      }
      expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
    }
    const token = `ahub_${randomBytes(32).toString("base64url")}`;
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const id = globalThis.crypto.randomUUID();
    const row = this.store.createAccessToken({
      id,
      accountId: account.id,
      name,
      tokenHash,
      prefix: token.slice(0, 12),
      role: account.role,
      providerId: account.providerId ?? null,
      externalUserId: account.providerUserId ?? null,
      expiresAt,
    });
    this.store.recordAudit({
      actor: account.username,
      action: "auth.token.created",
      targetType: "access_token",
      targetId: row.id,
      detail: { name, prefix: row.prefix, role: row.role },
    });
    return { token, accessToken: this.accessTokenView(row) };
  }

  private accessTokenView(row: ReturnType<HubStore["createAccessToken"]>): Record<string, unknown> {
    return {
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      role: row.role,
      providerId: row.providerId,
      createdAt: row.createdAt,
      lastUsedAt: row.lastUsedAt,
      expiresAt: row.expiresAt,
    };
  }

  listAccessTokens(user: AuthUser | null | undefined): Array<Record<string, unknown>> {
    const account = this.requireUser(user);
    return this.store.listAccessTokens(account.id).map((row) => this.accessTokenView(row));
  }

  revokeAccessToken(user: AuthUser | null | undefined, id: string): { ok: true } {
    const account = this.requireUser(user);
    const deleted = this.store.revokeAccessToken(account.id, id);
    if (!deleted) throw new ServiceError(404, "访问令牌不存在", { code: "not_found" });
    this.store.recordAudit({
      actor: account.username,
      action: "auth.token.revoked",
      targetType: "access_token",
      targetId: id,
    });
    return { ok: true };
  }

  authenticateAccessToken(token: string): AuthUser | null {
    if (!token.startsWith("ahub_")) return null;
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const row = this.store.findAccessTokenByHash(tokenHash);
    if (!row) return null;
    const account = this.store.getAccount(row.accountId);
    if (!account) return null;
    return {
      id: row.accountId,
      username: account.username || "user",
      email: account.email,
      role: row.role === "admin" ? "admin" : "user",
      providerId: row.providerId ?? "token",
      providerUserId: row.externalUserId ?? row.id,
      providerRole: row.role === "admin" ? "admin" : "user",
    };
  }

  logoutSession(sid: string | null | undefined, user?: AuthUser | null): void {
    if (sid) this.store.deleteSession(this.hashSessionId(sid));
    if (user) {
      this.store.recordAudit({
        actor: user.username,
        action: "auth.logout",
        targetType: "user",
        targetId: String(user.id),
        detail: user.providerId ? { provider: user.providerId } : undefined,
      });
    }
  }

  requireUser(user: AuthUser | null | undefined): AuthUser {
    if (!user) throw new ServiceError(401, "请先登录 Agent 平台账号", { code: "unauthorized" });
    return user;
  }

  canManagePackage(name: string, user: AuthUser | null | undefined): boolean {
    if (!user) return false;
    if (user.role === "admin") return true;
    const meta = this.store.getPackageMeta(name);
    return Boolean(meta && meta.ownerId === user.id);
  }

  assertCanManagePackage(name: string, user: AuthUser | null | undefined): AuthUser {
    const actor = this.requireUser(user);
    if (!this.canManagePackage(name, actor)) {
      throw new ServiceError(403, "你没有权限管理这个配置包", { code: "forbidden" });
    }
    return actor;
  }

  // ------------------------------------------------------- package meta

  private defaultMetaFor(name: string, seedInput: { title?: string | null; description?: string | null; tags?: string[] | null; skills?: string[] | null }): {
    category: string;
    icon: string;
    ownerId: number;
    ownerUsername: string;
    featured: boolean;
  } {
    const category = inferCategory({ name, ...seedInput });
    return {
      category,
      icon: defaultIconForCategory(category),
      ownerId: 0,
      ownerUsername: "AgentHUB",
      featured: false,
    };
  }

  private metaFor(name: string, seedInput: { title?: string | null; description?: string | null; tags?: string[] | null; skills?: string[] | null } = {}): {
    meta: ReturnType<HubStore["ensurePackageMeta"]>;
    title: string | null;
    description: string | null;
    tags: string[] | null;
  } {
    let meta = this.store.getPackageMeta(name);
    if (!meta) meta = this.store.ensurePackageMeta(name, this.defaultMetaFor(name, seedInput));
    const title = meta.titleOverride ?? null;
    const description = meta.descriptionOverride ?? null;
    const tags = meta.tagsOverride ?? null;
    return { meta, title, description, tags };
  }

  getCategories(): { categories: Array<Record<string, unknown>>; total: number } {
    const packages = this.listPackages();
    return {
      total: packages.length,
      categories: AGENT_CATEGORIES.map((category) => ({
        ...category,
        count: packages.filter((pkg) => pkg.category === category.id).length,
      })),
    };
  }


  // ------------------------------------------------------------ import

  private assertLocalImportAllowed(sourcePath: string): string {
    let real: string;
    try {
      real = realpathSync(sourcePath);
    } catch {
      throw new ServiceError(400, `source path does not exist: ${sourcePath}`);
    }
    if (this.allowedImportRoots.length === 0) {
      throw new ServiceError(403, "local directory imports are disabled; upload a zip archive instead", {
        code: "local_import_disabled",
      });
    }
    if (!this.allowedImportRoots.some((root) => isInside(root, real))) {
      throw new ServiceError(403, "source path is outside the allowed import roots", { code: "import_path_denied" });
    }
    return real;
  }

  private stageImportResult(
    result: ImportResult,
    meta: {
      filename?: string;
      sourcePath?: string;
      format?: ImportFormat;
      owner?: { id: number; username: string };
      packageType?: PackageType;
      apkgOptions?: Record<string, unknown> | null;
    },
    actor: string,
  ): { import: ImportRow; validation: BundleValidationReport; stagedDir: string } {
    const digest = draftDigest(result.draft);
    const stagingId = globalThis.crypto.randomUUID();
    const stagedDir = join(this.stagingRoot, stagingId);
    writeBundleDraft(result.draft, stagedDir, { force: true });
    const validation = validateBundleDraft(result.draft);
    const row = this.store.createImport({
      format: meta.format ?? result.report.detectedFormat,
      filename: meta.filename ?? null,
      sourcePath: meta.sourcePath ?? null,
      sourceDigest: result.report.source.digest ?? null,
      digest,
      packageName: result.draft.package.name,
      packageVersion: result.draft.package.version,
      report: result.report as unknown as Record<string, unknown>,
      stagedRef: stagingId,
      status: "previewed",
      actor,
      ownerId: meta.owner?.id ?? null,
      ownerUsername: meta.owner?.username ?? null,
      packageType: meta.packageType ?? "plain",
      apkgOptions: meta.apkgOptions ?? null,
    });
    this.store.recordAudit({
      actor,
      action: "import.previewed",
      targetType: "import",
      targetId: row.id,
      detail: { format: row.format, package: `${row.packageName}@${row.packageVersion}`, digest },
    });
    return { import: row, validation, stagedDir };
  }

  async previewImportZip(buffer: Uint8Array, options: { filename?: string; format?: ImportFormat; actor?: string } = {}): Promise<{
    import: ImportRow;
    validation: BundleValidationReport;
  }> {
    const actor = options.actor ?? "local";
    try {
      const result = await importZipBuffer(buffer, { filename: options.filename, format: options.format });
      const staged = this.stageImportResult(result, { filename: options.filename, format: options.format }, actor);
      return { import: staged.import, validation: staged.validation };
    } catch (error) {
      if (error instanceof ServiceError) throw error;
      throw new ServiceError(400, `import failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async previewImportDirectory(sourcePath: string, options: { format?: ImportFormat; actor?: string } = {}): Promise<{
    import: ImportRow;
    validation: BundleValidationReport;
  }> {
    const real = this.assertLocalImportAllowed(sourcePath);
    const actor = options.actor ?? "local";
    try {
      const result = importDirectory(real, { format: options.format });
      const staged = this.stageImportResult(result, { sourcePath: real, format: options.format }, actor);
      return { import: staged.import, validation: staged.validation };
    } catch (error) {
      if (error instanceof ServiceError) throw error;
      throw new ServiceError(400, `import failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // -------------------------------------------------------- publishing

  private skillsFromDraft(draft: { files: Array<{ path: string }> }): string[] {
    const names = new Set<string>();
    for (const file of draft.files) {
      const parts = file.path.split("/");
      if (parts.length === 4 && parts[0] === ".pi" && parts[1] === "skills" && parts[3].toLowerCase() === "skill.md") {
        names.add(parts[2]);
      }
    }
    return [...names].sort();
  }

  getApkgCapabilities() {
    return this.apkg.status();
  }

  getAdminStatus(meta: { version: string; uptimeSeconds: number }): Record<string, unknown> {
    const reviewCounts: Record<string, number> = {
      approved: 0,
      rejected: 0,
      revoked: 0,
      unreviewed: 0,
      stale: 0,
    };
    for (const row of this.store.listAllVersions()) {
      const { reviewStatus } = this.effectiveReviewState(row);
      reviewCounts[reviewStatus] = (reviewCounts[reviewStatus] ?? 0) + 1;
    }
    return {
      service: {
        name: "agenthub",
        version: meta.version,
        uptimeSeconds: meta.uptimeSeconds,
      },
      counts: this.store.getAdminCounts(),
      reviews: reviewCounts,
      apkg: this.getApkgCapabilities(),
      auth: {
        authDisabled: this.authDisabled,
        providers: this.authProviders.map((provider) => ({
          id: provider.id,
          label: provider.label,
          trustedAdmins: Boolean(provider.trustedAdmins),
        })),
      },
      share: {
        originsConfigured: this.shareOrigins.length,
      },
      auditRetentionDays: this.auditRetentionDays || null,
    };
  }

  // ---------------------------------------------------------- reviews

  /** Review is valid only while it approves the exact bytes of the currently published version. */
  private isVersionReviewed(row: VersionRow): boolean {
    if (row.status !== "published") return false;
    const review = this.store.getReview(row.packageName, row.version);
    return Boolean(review && review.status === "approved" && review.digest === row.digest);
  }

  private decoratedVersion(row: VersionRow): VersionRow & { reviewed: boolean; reviewedAt: string | null } {
    const review = this.store.getReview(row.packageName, row.version);
    const reviewed = Boolean(row.status === "published" && review && review.status === "approved" && review.digest === row.digest);
    return { ...row, reviewed, reviewedAt: reviewed && review ? review.updatedAt : null };
  }

  private effectiveReviewState(row: VersionRow): {
    reviewStatus: ReviewStatus | "unreviewed" | "stale";
    review: ReviewRow | null;
    reviewed: boolean;
  } {
    const review = this.store.getReview(row.packageName, row.version);
    if (!review) return { reviewStatus: "unreviewed", review: null, reviewed: false };
    if (review.digest !== row.digest) return { reviewStatus: "stale", review, reviewed: false };
    return { reviewStatus: review.status, review, reviewed: this.isVersionReviewed(row) };
  }

  /** Admin-only: list all package versions together with their current review state. */
  listReviews(filter: { status?: string } = {}): Array<Record<string, unknown>> {
    const entries: Array<Record<string, unknown>> = [];
    for (const row of this.store.listAllVersions()) {
      const { reviewStatus, review, reviewed } = this.effectiveReviewState(row);
      const meta = this.store.getPackageMeta(row.packageName);
      const latest = latestVersion(this.store.listVersions(row.packageName));
      entries.push({
        packageName: row.packageName,
        version: row.version,
        title: row.title,
        ownerName: meta?.ownerUsername ?? null,
        ownerId: meta?.ownerId ?? null,
        packageType: row.packageType,
        digest: row.digest,
        versionStatus: row.status,
        reviewStatus,
        reviewed,
        latestPublished: latest?.version === row.version,
        reviewer: review?.reviewer ?? null,
        note: review?.note ?? null,
        reviewedAt: reviewed ? review?.updatedAt ?? null : null,
        updatedAt: review?.updatedAt ?? row.publishedAt ?? row.createdAt,
      });
    }
    const wanted = typeof filter.status === "string" ? filter.status.trim() : "";
    const filtered = wanted ? entries.filter((entry) => entry.reviewStatus === wanted) : entries;
    return filtered.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  private reviewView(row: ReviewRow, version?: VersionRow): Record<string, unknown> {
    const digestMatches = version ? version.digest === row.digest : undefined;
    return {
      packageName: row.packageName,
      version: row.version,
      digest: row.digest,
      status: row.status,
      reviewer: row.reviewer,
      note: row.note,
      createdAt: row.createdAt,
      reviewedAt: row.updatedAt,
      ...(version
        ? { digestMatches, reviewed: Boolean(version.status === "published" && row.status === "approved" && digestMatches) }
        : {}),
    };
  }

  /** Admin-only: approve, reject or revoke a version review (bound to the exact artifact digest). */
  reviewVersion(
    name: string,
    version: string,
    input: Record<string, unknown>,
    user: AuthUser | null | undefined,
  ): Record<string, unknown> {
    const actor = this.requireUser(user);
    if (actor.role !== "admin") {
      throw new ServiceError(403, "只有 AgentHUB 管理员可以审核配置包", { code: "forbidden" });
    }
    if (!isRecord(input)) throw badRequest("请求内容必须是 JSON 对象");
    const decision = input.decision;
    if (decision !== "approved" && decision !== "rejected" && decision !== "revoked") {
      throw badRequest("decision 必须是 approved、rejected 或 revoked");
    }
    const row = this.requireVersion(name, version);
    if (row.status !== "published" && decision !== "revoked") {
      throw new ServiceError(409, "只能审核已发布的版本", { code: "version_not_published" });
    }
    let note: string | null = null;
    if (input.note !== undefined && input.note !== null) {
      if (typeof input.note !== "string") throw badRequest("note 必须是字符串");
      note = input.note.trim().slice(0, 1000) || null;
    }
    const saved = this.store.setReview({
      packageName: row.packageName,
      version: row.version,
      digest: row.digest,
      status: decision,
      reviewer: actor.username,
      note,
    });
    this.store.recordAudit({
      actor: actor.username,
      action: `package.review.${decision}`,
      targetType: "package",
      targetId: `${row.packageName}@${row.version}`,
      detail: { decision, digest: row.digest, packageType: row.packageType, ...(note ? { note } : {}) },
    });
    return {
      review: this.reviewView(saved, row),
      version: this.decoratedVersion(row),
      package: this.getPackage(row.packageName, actor).package as Record<string, unknown>,
    };
  }

  /** Latest published version that is currently officially reviewed, or 404. */
  private reviewedRelease(name: string): { version: VersionRow; review: ReviewRow } {
    const versions = this.store.listVersions(name);
    if (versions.length === 0) throw new ServiceError(404, `package not found: ${name}`);
    const latest = latestVersion(versions);
    if (!latest || !this.isVersionReviewed(latest)) {
      throw new ServiceError(404, "该 Agents 包当前没有官方已审核版本", { code: "not_reviewed" });
    }
    const review = this.store.getReview(name, latest.version);
    if (!review) throw new ServiceError(404, "该 Agents 包当前没有官方已审核版本", { code: "not_reviewed" });
    return { version: latest, review };
  }

  /** Reviewed feed for WebUI direct install/update: only packages whose latest published version is approved. */
  getReviewedPackages(
    query: { q?: string; tag?: string; category?: string; sort?: string; limit?: number } = {},
  ): { total: number; limit: number; items: Array<Record<string, unknown>> } {
    const all = this.listPackages({
      q: query.q,
      tag: query.tag,
      category: query.category,
      sort: query.sort,
      status: "published",
      reviewed: true,
    });
    const limitRaw = typeof query.limit === "number" ? query.limit : Number(query.limit ?? 50);
    const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, Math.floor(limitRaw))) : 50;
    const items = all.slice(0, limit).map((item) => this.decorateReviewedItem(item));
    return { total: all.length, limit, items };
  }

  private decorateReviewedItem(item: Record<string, unknown>): Record<string, unknown> {
    const name = String(item.name);
    const version = String(item.latestVersion ?? "");
    const row = version ? this.store.getVersion(name, version) : null;
    const review = row ? this.store.getReview(name, row.version) : null;
    return {
      ...item,
      reviewed: true,
      reviewedVersion: version || null,
      digest: row?.digest ?? null,
      sha256: row?.digest ?? null,
      reviewedAt: review?.updatedAt ?? null,
      reviewedBy: review?.reviewer ?? null,
      downloadUrl: `/api/v1/reviewed/packages/${encodeURIComponent(name)}/export`,
      versionDownloadUrl: version
        ? `/api/v1/packages/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}/export`
        : null,
    };
  }

  getReviewedPackage(name: string, user?: AuthUser | null): Record<string, unknown> {
    const { version, review } = this.reviewedRelease(name);
    const { package: packageView } = this.getPackage(name, user);
    const detail = this.getVersionDetail(name, version.version);
    return {
      package: packageView,
      version: {
        ...this.decorateReviewedItem({
          name,
          latestVersion: version.version,
          packageType: version.packageType,
        }),
        ...this.decoratedVersion(version),
        filesWithheld: detail.filesWithheld === true,
        files: detail.files,
        validation: {
          ...detail.validation,
          // Keep reviewed-detail responses byte-stable for ETag/If-None-Match.
          checkedAt: version.publishedAt ?? version.createdAt,
        },
        ...(detail.apkg ? { apkg: detail.apkg } : {}),
      },
      reviewedAt: review.updatedAt,
      reviewedBy: review.reviewer,
      digest: version.digest,
      sha256: version.digest,
      downloadUrl: `/api/v1/reviewed/packages/${encodeURIComponent(name)}/export`,
    };
  }

  async exportReviewedPackage(
    name: string,
    actor: string,
  ): Promise<{
    filename: string;
    buffer: Buffer;
    packageName: string;
    version: string;
    packageType: PackageType;
    digest: string;
    exportSha256: string;
    reviewedAt: string;
  }> {
    const { version, review } = this.reviewedRelease(name);
    const artifact = await this.exportVersionZip(name, version.version, actor);
    return {
      filename: artifact.filename,
      buffer: artifact.buffer,
      packageName: version.packageName,
      version: version.version,
      packageType: version.packageType,
      digest: version.digest,
      exportSha256: sha256Hex(artifact.buffer),
      reviewedAt: review.updatedAt,
    };
  }

  private packageTypeConflict(name: string, packageType: PackageType): { existingType: PackageType; requestedType: PackageType } | null {
    const meta = this.store.getPackageMeta(name);
    if (meta && meta.packageType !== packageType) {
      return { existingType: meta.packageType, requestedType: packageType };
    }
    const versions = this.store.listVersions(name);
    const mismatched = versions.find((version) => version.packageType !== packageType);
    if (mismatched) return { existingType: mismatched.packageType, requestedType: packageType };
    return null;
  }

  private assertPackageTypeCompatible(name: string, packageType: PackageType): void {
    const conflict = this.packageTypeConflict(name, packageType);
    if (!conflict) return;
    const typeLabel = (type: PackageType) => (type === "apkg" ? "加密 APKG 包" : "普通明文压缩包");
    throw new ServiceError(409, `配置包 ${name} 的类型是${typeLabel(conflict.existingType)}，不能以${typeLabel(conflict.requestedType)}发布新版本`, {
      code: "package_type_mismatch",
      details: conflict,
    });
  }

  private previewExistingInfo(
    name: string,
    version: string,
    user: AuthUser,
  ): {
    existingMeta: ReturnType<HubStore["getPackageMeta"]>;
    existingVersion: VersionRow | null;
    existingPackage: Record<string, unknown> | null;
    canPublish: boolean;
    typeConflict: { existingType: PackageType; requestedType: PackageType } | null;
  } {
    const existingMeta = this.store.getPackageMeta(name);
    const existingPackageRow = this.store.getPackage(name);
    const existingVersion = this.store.getVersion(name, version);
    const canOverwrite = !existingMeta
      ? !existingPackageRow || user.role === "admin"
      : existingMeta.ownerId === 0
        ? user.role === "admin"
        : existingMeta.ownerId === user.id || user.role === "admin";
    return {
      existingMeta,
      existingVersion,
      existingPackage: existingMeta
        ? {
            name,
            ownerUsername: existingMeta.ownerUsername,
            official: existingMeta.ownerId === 0,
            packageType: existingMeta.packageType,
            canPublishNewVersion: existingMeta.ownerId === user.id || user.role === "admin",
          }
        : null,
      canPublish: canOverwrite && !existingVersion,
      typeConflict: null,
    };
  }

  private syntheticApkgValidation(header: ApkgHeader, bytes: number, fingerprint: string): BundleValidationReport {
    return {
      schemaVersion: 1,
      ok: true,
      checkedAt: nowIso(),
      package: { name: header.name, title: header.title, version: header.version ?? "0.0.0" },
      issues: [
        {
          code: "apkg-opaque",
          severity: "info",
          message: "加密 APKG 包仅解析明文头；不保存、不导出明文内容，完整校验由 pi-web 导入时执行",
        },
      ],
      summary: { errors: 0, warnings: 0, infos: 1, files: 0, bytes },
    };
  }

  private previewPublishApkgBytes(
    buffer: Buffer,
    options: { filename?: string; user: AuthUser | null | undefined },
  ): Record<string, unknown> {
    const user = this.requireUser(options.user);
    let header: ApkgHeader;
    try {
      header = readApkgHeader(buffer);
    } catch (error) {
      throw new ServiceError(400, `加密包解析失败：${error instanceof Error ? error.message : String(error)}`, {
        code: "import_failed",
      });
    }
    if (normalizeBundleName(header.name).name !== header.name) {
      throw new ServiceError(400, `加密包包名不合法：${header.name}`, { code: "import_failed" });
    }
    const version = header.version?.trim() ?? "";
    if (!version) throw new ServiceError(400, "加密包头部缺少版本号", { code: "import_failed" });
    const fingerprint = sha256Hex(buffer);
    const stagingId = globalThis.crypto.randomUUID();
    const stagedDir = join(this.stagingRoot, stagingId);
    mkdirSync(stagedDir, { recursive: true });
    writeFileSync(join(stagedDir, "package.apkg"), buffer);
    const validation = this.syntheticApkgValidation(header, buffer.length, fingerprint);
    const report = {
      ...validation,
      detectedFormat: "apkg",
      generatedAt: nowIso(),
      source: { path: options.filename ?? "package.apkg", digest: `sha256:${fingerprint}` },
      apkg: { header, fingerprint, recipient: header.recipient, license: header.license },
      mapped: [],
      adapted: [],
      unsupported: [],
      findings: [
        { severity: "info", code: "apkg-opaque", message: "加密 APKG 包：只保存密文信封与明文头元数据，不保存明文包" },
      ],
      requiresReview: false,
    };
    const row = this.store.createImport({
      format: "apkg",
      filename: options.filename ?? "package.apkg",
      sourcePath: null,
      sourceDigest: `sha256:${fingerprint}`,
      digest: fingerprint,
      packageName: header.name,
      packageVersion: version,
      report: report as unknown as Record<string, unknown>,
      stagedRef: stagingId,
      status: "previewed",
      actor: user.username,
      ownerId: user.id,
      ownerUsername: user.username,
      packageType: "apkg",
      apkgOptions: null,
    });
    this.store.recordAudit({
      actor: user.username,
      action: "import.previewed",
      targetType: "import",
      targetId: row.id,
      detail: { format: "apkg", package: `${header.name}@${version}`, digest: fingerprint, packageType: "apkg" },
    });
    const skills: string[] = [];
    const category = inferCategory({
      name: header.name,
      title: header.title,
      description: header.description,
      tags: [],
      skills,
    });
    const existing = this.previewExistingInfo(header.name, version, user);
    const typeConflict = this.packageTypeConflict(header.name, "apkg");
    return {
      import: row,
      validation,
      packageType: "apkg",
      draft: {
        name: header.name,
        title: header.title,
        description: header.description ?? "",
        version,
        tags: [],
        prompts: [],
        whenToUse: "",
        skills,
        source: { format: "apkg-upload", fingerprint },
        packageType: "apkg",
      },
      apkg: {
        mode: "uploaded",
        header,
        fingerprint,
        recipient: header.recipient,
        license: header.license,
        bytes: buffer.length,
      },
      suggestions: { category, icon: defaultIconForCategory(category) },
      existingPackage: existing.existingPackage,
      canPublish: existing.canPublish && !typeConflict,
      ...(typeConflict ? { typeConflict } : {}),
      apkgCapabilities: this.getApkgCapabilities(),
    };
  }

  /** Preview a user-uploaded bundle for publishing (staged; requires login). */
  async previewPublishZip(
    buffer: Uint8Array,
    options: {
      filename?: string;
      user: AuthUser | null | undefined;
      packageType?: unknown;
      apkgOptions?: unknown;
    },
  ): Promise<Record<string, unknown>> {
    const user = this.requireUser(options.user);
    const rawType = options.packageType;
    if (rawType !== undefined && rawType !== null && rawType !== "" && rawType !== "plain" && rawType !== "apkg") {
      throw badRequest("packageType 必须是 plain 或 apkg");
    }
    const requestedType: PackageType = rawType === "apkg" ? "apkg" : "plain";
    if (isApkgBytes(buffer)) {
      if (rawType === "plain") {
        throw new ServiceError(400, "这是加密 .apkg 文件，包类型必须为 apkg", { code: "package_type_mismatch" });
      }
      return this.previewPublishApkgBytes(Buffer.from(buffer), { filename: options.filename, user });
    }
    if (requestedType === "apkg") {
      const capabilities = this.getApkgCapabilities();
      if (!capabilities.available) {
        throw new ServiceError(503, capabilities.error ?? "加密打包服务不可用", { code: "apkg_unavailable" });
      }
      const normalizedOptions = normalizeApkgOptions(options.apkgOptions);
      if (normalizedOptions.watermarkMd && !capabilities.watermarkAvailable) {
        throw new ServiceError(400, "当前未配置水印客户标识，不能开启 watermarkMd", { code: "apkg_watermark_unavailable" });
      }
      return this.previewPublishPlainWithType(buffer, options, user, "apkg", apkgOptionsToJson(normalizedOptions));
    }
    return this.previewPublishPlainWithType(buffer, options, user, "plain", null);
  }

  private async previewPublishPlainWithType(
    buffer: Uint8Array,
    options: { filename?: string },
    user: AuthUser,
    packageType: PackageType,
    apkgOptions: Record<string, unknown> | null,
  ): Promise<Record<string, unknown>> {
    let result: ImportResult;
    try {
      result = await importZipBuffer(buffer, { filename: options.filename });
    } catch (error) {
      throw new ServiceError(400, `配置包解析失败：${error instanceof Error ? error.message : String(error)}`, {
        code: "import_failed",
      });
    }
    const staged = this.stageImportResult(
      result,
      {
        filename: options.filename,
        owner: { id: user.id, username: user.username },
        packageType,
        apkgOptions,
      },
      user.username,
    );
    const pkg = result.draft.package;
    const skills = this.skillsFromDraft(result.draft);
    const category = inferCategory({
      name: pkg.name,
      title: pkg.title,
      description: pkg.description,
      tags: pkg.tags,
      skills,
    });
    const existing = this.previewExistingInfo(pkg.name, pkg.version, user);
    const typeConflict = this.packageTypeConflict(pkg.name, packageType);
    return {
      import: staged.import,
      validation: staged.validation,
      packageType,
      draft: {
        name: pkg.name,
        title: pkg.title,
        description: pkg.description ?? "",
        version: pkg.version,
        tags: pkg.tags ?? [],
        prompts: pkg.prompts ?? [],
        whenToUse: pkg.whenToUse ?? "",
        skills,
        source: pkg.source ?? null,
      },
      ...(packageType === "apkg"
        ? { apkg: { mode: "pack-on-publish", options: apkgOptions } }
        : {}),
      suggestions: { category, icon: defaultIconForCategory(category) },
      existingPackage: existing.existingPackage,
      canPublish: existing.canPublish && !typeConflict,
      ...(typeConflict ? { typeConflict } : {}),
      apkgCapabilities: this.getApkgCapabilities(),
    };
  }

  /** Publish a staged upload as the calling user's Agents package (plain zip or .apkg). */
  async publishImport(
    importId: string,
    input: Record<string, unknown>,
    user: AuthUser | null | undefined,
  ): Promise<{ import: ImportRow; version: VersionRow; validation: BundleValidationReport; package: Record<string, unknown> }> {
    const author = this.requireUser(user);
    if (!isRecord(input)) throw badRequest("请求内容必须是 JSON 对象");
    const row = this.store.getImport(importId);
    if (!row) throw new ServiceError(404, "发布草稿不存在或已过期");
    if (row.status !== "previewed") throw new ServiceError(409, "该发布草稿已处理或已过期");
    if (row.ownerId !== author.id && author.role !== "admin") {
      throw new ServiceError(403, "不能发布其他用户的上传草稿", { code: "forbidden" });
    }
    if (!row.stagedRef) throw new ServiceError(409, "发布草稿缺少暂存文件，请重新上传");
    const stagedDir = join(this.stagingRoot, row.stagedRef);
    if (!existsSync(stagedDir)) throw new ServiceError(409, "发布草稿暂存文件已失效，请重新上传");
    const packageType: PackageType = row.packageType === "apkg" ? "apkg" : "plain";
    if (input.packageType !== undefined && input.packageType !== null && input.packageType !== packageType) {
      throw badRequest("包类型与上传预览不一致，请重新上传预览");
    }
    if (row.format === "apkg") return this.publishOpaqueApkg(row, stagedDir, input, author);

    const loaded = loadBundleFromDirectory(stagedDir);
    if (!loaded.draft) throw new ServiceError(422, "无法读取暂存配置包");
    const pkg = { ...loaded.draft.package };
    if (input.title !== undefined) {
      if (typeof input.title !== "string" || !input.title.trim()) throw badRequest("标题不能为空");
      pkg.title = input.title.trim().slice(0, 200);
    }
    if (input.description !== undefined) {
      if (input.description !== null && typeof input.description !== "string") throw badRequest("描述必须是字符串");
      const value = typeof input.description === "string" ? input.description.trim().slice(0, 5000) : "";
      if (value) pkg.description = value;
      else delete pkg.description;
    }
    if (input.tags !== undefined) {
      const raw = Array.isArray(input.tags)
        ? input.tags
        : typeof input.tags === "string"
          ? input.tags.split(/[,，]/).map((item) => item.trim()).filter(Boolean)
          : null;
      if (!raw) throw badRequest("标签必须是数组或逗号分隔的字符串");
      const tags = normalizeTags(raw);
      if (tags) pkg.tags = tags;
      else delete pkg.tags;
    }
    if (input.version !== undefined) {
      if (typeof input.version !== "string" || !input.version.trim()) throw badRequest("版本号不能为空");
      pkg.version = input.version.trim();
    }
    const skills = this.skillsFromDraft(loaded.draft);
    let category: string;
    if (input.category === undefined || input.category === null || input.category === "") {
      category = inferCategory({ name: pkg.name, title: pkg.title, description: pkg.description, tags: pkg.tags, skills });
    } else if (isKnownCategory(input.category)) {
      category = input.category;
    } else {
      throw badRequest("无效的分类");
    }
    const iconInput = typeof input.icon === "string" ? input.icon.trim().slice(0, 16) : "";
    const icon = iconInput || defaultIconForCategory(category);
    const modifiedDraft = { ...loaded.draft, package: pkg };
    const validation = validateBundleDraft(modifiedDraft);
    if (!validation.ok) {
      throw new ServiceError(422, "配置包校验未通过，请先修复错误再发布", {
        code: "validation_failed",
        details: validation,
      });
    }
    const existingMeta = this.store.getPackageMeta(pkg.name);
    const existingPackage = this.store.getPackage(pkg.name);
    if (existingMeta) {
      if (existingMeta.ownerId === 0 && author.role !== "admin") {
        throw new ServiceError(403, `名称 ${pkg.name} 已被官方配置包占用，请修改 .pi/bundle.json 的 name 后重新上传`, {
          code: "package_name_reserved",
        });
      }
      if (existingMeta.ownerId !== 0 && existingMeta.ownerId !== author.id && author.role !== "admin") {
        throw new ServiceError(403, `名称 ${pkg.name} 已被其他用户使用，请修改配置包 name 后再发布`, {
          code: "package_name_taken",
        });
      }
    } else if (existingPackage && author.role !== "admin") {
      throw new ServiceError(403, `名称 ${pkg.name} 已被占用，请修改配置包 name 后再发布`, {
        code: "package_name_taken",
      });
    }
    this.assertPackageTypeCompatible(pkg.name, packageType);
    if (this.store.getVersion(pkg.name, pkg.version)) {
      throw new ServiceError(409, `版本 ${pkg.name}@${pkg.version} 已存在，请更新 .pi/bundle.json 的 version 后再发布`, {
        code: "version_exists",
      });
    }
    const now = nowIso();
    let digest: string;
    let manifest: Record<string, unknown>;
    let source: Record<string, unknown>;
    let report: Record<string, unknown>;
    let apkgMeta: Record<string, unknown> | null = null;
    if (packageType === "apkg") {
      const options = normalizeApkgOptions(row.apkgOptions ?? input.apkgOptions);
      const capabilities = this.apkg.status();
      if (!capabilities.available) {
        throw new ServiceError(503, capabilities.error ?? "加密打包服务不可用", { code: "apkg_unavailable" });
      }
      if (options.watermarkMd && !capabilities.watermarkAvailable) {
        throw new ServiceError(400, "当前未配置水印客户标识，不能开启 watermarkMd", { code: "apkg_watermark_unavailable" });
      }
      const zipBuffer = await draftToZip(modifiedDraft);
      const packed = await this.apkg.pack(zipBuffer, options, {
        name: pkg.name,
        title: pkg.title,
        description: pkg.description,
        version: pkg.version,
        channel: pkg.channel ?? "stable",
      });
      const stored = this.apkgArtifacts.put(packed.bytes);
      digest = stored.digest;
      manifest = { name: pkg.name, title: pkg.title, description: pkg.description, version: pkg.version, channel: pkg.channel ?? "stable" };
      report = validation as unknown as Record<string, unknown>;
      source = {
        format: "agenthub-apkg",
        owner: author.username,
        recipient: packed.header.recipient,
        ...(packed.header.buyer ? { buyer: packed.header.buyer } : {}),
      };
      apkgMeta = {
        mode: "packed",
        header: packed.header,
        recipient: packed.header.recipient,
        license: packed.header.license,
        fingerprint: packed.fingerprint,
        sha256: stored.digest,
        bytes: packed.bytes.length,
        options: apkgOptionsToJson(options),
        skills,
      };
    } else {
      const artifact = this.artifacts.writeDraft(modifiedDraft);
      digest = artifact.digest;
      manifest = pkg as unknown as Record<string, unknown>;
      report = validation as unknown as Record<string, unknown>;
      source = pkg.source
        ? (pkg.source as unknown as Record<string, unknown>)
        : { format: "agenthub-publish", owner: author.username };
    }
    this.store.upsertPackage(pkg.name, pkg.title, pkg.description ?? null);
    const version = this.store.saveVersion({
      packageName: pkg.name,
      version: pkg.version,
      channel: pkg.channel ?? "stable",
      title: pkg.title,
      description: pkg.description ?? null,
      manifest,
      source,
      digest,
      artifactRef: digest,
      status: "published",
      report,
      createdAt: now,
      publishedAt: now,
      packageType,
      apkgMeta,
    });
    if (!existingMeta) {
      this.store.ensurePackageMeta(pkg.name, {
        ownerId: author.id,
        ownerUsername: author.username,
        packageType,
        category,
        icon,
        featured: false,
      });
    } else {
      this.store.updatePackageMeta(pkg.name, {
        packageType,
        category,
        icon,
        titleOverride: null,
        descriptionOverride: null,
        tagsOverride: null,
      });
    }
    const updatedImport = this.store.updateImport(importId, {
      status: "applied",
      appliedAt: now,
      digest,
      packageName: pkg.name,
      packageVersion: pkg.version,
    })!;
    rmSync(stagedDir, { recursive: true, force: true });
    this.store.recordAudit({
      actor: author.username,
      action: "package.published",
      targetType: "package",
      targetId: `${pkg.name}@${pkg.version}`,
      detail: { importId, digest, category, icon, version: pkg.version, packageType },
    });
    return { import: updatedImport, version: this.decoratedVersion(version), validation, package: this.getPackage(pkg.name, author).package as Record<string, unknown> };
  }

  private publishOpaqueApkg(
    row: ImportRow,
    stagedDir: string,
    input: Record<string, unknown>,
    author: AuthUser,
  ): { import: ImportRow; version: VersionRow; validation: BundleValidationReport; package: Record<string, unknown> } {
    const apkgFile = join(stagedDir, "package.apkg");
    if (!existsSync(apkgFile)) throw new ServiceError(409, "发布草稿缺少加密包文件，请重新上传");
    const buffer = readFileSync(apkgFile);
    const digest = sha256Hex(buffer);
    if (row.digest && row.digest !== digest) {
      throw new ServiceError(409, "staged bundle changed since preview; re-import", { code: "staging_digest_mismatch" });
    }
    let header: ApkgHeader;
    try {
      header = readApkgHeader(buffer);
    } catch (error) {
      throw new ServiceError(422, `加密包无法读取：${error instanceof Error ? error.message : String(error)}`, { code: "import_unreadable" });
    }
    if (normalizeBundleName(header.name).name !== header.name) {
      throw new ServiceError(422, `加密包包名不合法：${header.name}`, { code: "import_unreadable" });
    }
    const versionText = header.version?.trim() ?? "";
    if (!versionText) throw new ServiceError(422, "加密包缺少版本号", { code: "import_unreadable" });
    if (input.version !== undefined && (typeof input.version !== "string" || input.version.trim() !== versionText)) {
      throw new ServiceError(400, "加密包的版本号已写入包体，不能修改；请重新打包后上传", { code: "version_locked" });
    }
    const existingMeta = this.store.getPackageMeta(header.name);
    const existingPackage = this.store.getPackage(header.name);
    if (existingMeta) {
      if (existingMeta.ownerId === 0 && author.role !== "admin") {
        throw new ServiceError(403, `名称 ${header.name} 已被官方配置包占用，请修改包名后重新打包发布`, {
          code: "package_name_reserved",
        });
      }
      if (existingMeta.ownerId !== 0 && existingMeta.ownerId !== author.id && author.role !== "admin") {
        throw new ServiceError(403, `名称 ${header.name} 已被其他用户使用，请修改包名后再发布`, {
          code: "package_name_taken",
        });
      }
    } else if (existingPackage && author.role !== "admin") {
      throw new ServiceError(403, `名称 ${header.name} 已被占用，请修改包名后再发布`, { code: "package_name_taken" });
    }
    this.assertPackageTypeCompatible(header.name, "apkg");
    if (this.store.getVersion(header.name, versionText)) {
      throw new ServiceError(409, `版本 ${header.name}@${versionText} 已存在，请更新版本号后重新打包`, {
        code: "version_exists",
      });
    }
    let titleOverride: string | null = null;
    if (input.title !== undefined) {
      if (typeof input.title !== "string" || !input.title.trim()) throw badRequest("标题不能为空");
      const value = input.title.trim().slice(0, 200);
      if (value !== header.title) titleOverride = value;
    }
    let descriptionOverride: string | null = null;
    if (input.description !== undefined) {
      if (input.description !== null && typeof input.description !== "string") throw badRequest("描述必须是字符串");
      const value = typeof input.description === "string" ? input.description.trim().slice(0, 5000) : "";
      const base = header.description ?? "";
      if (value !== base) descriptionOverride = value || null;
    }
    let tagsOverride: string[] | null = null;
    if (input.tags !== undefined) {
      const raw = Array.isArray(input.tags)
        ? input.tags
        : typeof input.tags === "string"
          ? input.tags.split(/[,，]/).map((item) => item.trim()).filter(Boolean)
          : null;
      if (!raw) throw badRequest("标签必须是数组或逗号分隔的字符串");
      tagsOverride = normalizeTags(raw) ?? null;
    }
    const skills: string[] = [];
    let category: string;
    if (input.category === undefined || input.category === null || input.category === "") {
      category = inferCategory({ name: header.name, title: header.title, description: header.description, tags: tagsOverride ?? [], skills });
    } else if (isKnownCategory(input.category)) {
      category = input.category;
    } else {
      throw badRequest("无效的分类");
    }
    const iconInput = typeof input.icon === "string" ? input.icon.trim().slice(0, 16) : "";
    const icon = iconInput || defaultIconForCategory(category);
    const stored = this.apkgArtifacts.put(buffer);
    if (stored.digest !== digest) {
      throw new ServiceError(409, "加密包摘要不一致，请重新上传", { code: "staging_digest_mismatch" });
    }
    const now = nowIso();
    const report = row.report && typeof row.report === "object" ? row.report : (this.syntheticApkgValidation(header, buffer.length, digest) as unknown as Record<string, unknown>);
    const validation: BundleValidationReport = {
      schemaVersion: 1,
      ok: true,
      checkedAt: typeof report.checkedAt === "string" ? report.checkedAt : now,
      package: { name: header.name, title: header.title, version: versionText },
      issues: Array.isArray(report.issues) ? (report.issues as BundleValidationReport["issues"]) : [],
      summary:
        report.summary && typeof report.summary === "object"
          ? (report.summary as BundleValidationReport["summary"])
          : { errors: 0, warnings: 0, infos: 1, files: 0, bytes: buffer.length },
    };
    this.store.upsertPackage(header.name, header.title, header.description ?? null);
    const apkgMeta = {
      mode: "uploaded",
      header,
      recipient: header.recipient,
      license: header.license,
      fingerprint: digest,
      sha256: digest,
      bytes: buffer.length,
      skills,
    };
    const version = this.store.saveVersion({
      packageName: header.name,
      version: versionText,
      channel: header.channel ?? "stable",
      title: header.title,
      description: header.description ?? null,
      manifest: {
        name: header.name,
        title: header.title,
        ...(header.description ? { description: header.description } : {}),
        version: versionText,
        channel: header.channel ?? "stable",
      },
      source: {
        format: "apkg-upload",
        owner: author.username,
        recipient: header.recipient,
        ...(header.buyer ? { buyer: header.buyer } : {}),
      },
      digest,
      artifactRef: digest,
      status: "published",
      report,
      createdAt: now,
      publishedAt: now,
      packageType: "apkg",
      apkgMeta,
    });
    if (!existingMeta) {
      this.store.ensurePackageMeta(header.name, {
        ownerId: author.id,
        ownerUsername: author.username,
        packageType: "apkg",
        category,
        icon,
        featured: false,
      });
    }
    this.store.updatePackageMeta(header.name, {
      packageType: "apkg",
      category,
      icon,
      titleOverride,
      descriptionOverride,
      tagsOverride,
    });
    const updatedImport = this.store.updateImport(row.id, {
      status: "applied",
      appliedAt: now,
      digest,
      packageName: header.name,
      packageVersion: versionText,
    })!;
    rmSync(stagedDir, { recursive: true, force: true });
    this.store.recordAudit({
      actor: author.username,
      action: "package.published",
      targetType: "package",
      targetId: `${header.name}@${versionText}`,
      detail: { importId: row.id, digest, category, icon, version: versionText, packageType: "apkg", recipient: header.recipient },
    });
    return {
      import: updatedImport,
      version: this.decoratedVersion(version),
      validation,
      package: this.getPackage(header.name, author).package as Record<string, unknown>,
    };
  }

  updatePackageMetaForUser(name: string, input: Record<string, unknown>, user: AuthUser | null | undefined): Record<string, unknown> {
    const author = this.assertCanManagePackage(name, user);
    if (!isRecord(input)) throw badRequest("请求内容必须是 JSON 对象");
    const existing = this.store.getPackageMeta(name);
    if (!existing) throw new ServiceError(404, `package meta not found: ${name}`);
    const patch: Partial<Pick<ReturnType<HubStore["ensurePackageMeta"]>, "titleOverride" | "descriptionOverride" | "tagsOverride" | "category" | "icon">> = {};
    if (input.title !== undefined) {
      if (input.title !== null && typeof input.title !== "string") throw badRequest("标题必须是字符串");
      const value = typeof input.title === "string" ? input.title.trim().slice(0, 200) : "";
      patch.titleOverride = value || null;
    }
    if (input.description !== undefined) {
      if (input.description !== null && typeof input.description !== "string") throw badRequest("描述必须是字符串");
      const value = typeof input.description === "string" ? input.description.trim().slice(0, 5000) : "";
      patch.descriptionOverride = value || null;
    }
    if (input.tags !== undefined) {
      const raw = Array.isArray(input.tags)
        ? input.tags
        : typeof input.tags === "string"
          ? input.tags.split(/[,，]/).map((item) => item.trim()).filter(Boolean)
          : null;
      if (!raw) throw badRequest("标签必须是数组或逗号分隔的字符串");
      patch.tagsOverride = normalizeTags(raw) ?? null;
    }
    if (input.category !== undefined) {
      if (!isKnownCategory(input.category)) throw badRequest("无效的分类");
      patch.category = input.category;
    }
    if (input.icon !== undefined) {
      if (input.icon !== null && typeof input.icon !== "string") throw badRequest("图标必须是字符串");
      const value = typeof input.icon === "string" ? input.icon.trim().slice(0, 16) : "";
      patch.icon = value || null;
    }
    this.store.updatePackageMeta(name, patch);
    this.store.recordAudit({
      actor: author.username,
      action: "package.meta_updated",
      targetType: "package",
      targetId: name,
      detail: { fields: Object.keys(patch) },
    });
    return { package: this.getPackage(name, author).package };
  }

  toggleLike(name: string, user: AuthUser | null | undefined): { liked: boolean; likes: number } {
    const author = this.requireUser(user);
    this.getPackage(name, author);
    const result = this.store.togglePackageLike(name, author.id);
    this.store.recordAudit({
      actor: author.username,
      action: result.liked ? "package.liked" : "package.unliked",
      targetType: "package",
      targetId: name,
    });
    return result;
  }

  myLikes(user: AuthUser | null | undefined): Array<Record<string, unknown>> {
    const author = this.requireUser(user);
    const names = new Set(this.store.listLikedPackageNames(author.id).map((name) => name.toLowerCase()));
    return this.listPackages().filter((pkg) => names.has(String(pkg.name).toLowerCase()));
  }

  myPackages(user: AuthUser | null | undefined): Array<Record<string, unknown>> {
    const author = this.requireUser(user);
    return this.listPackages()
      .filter((pkg) => {
        const meta = this.store.getPackageMeta(String(pkg.name));
        if (!meta) return false;
        if (author.role === "admin") return true;
        return meta.ownerId === author.id;
      })
      .map((pkg) => {
        const versions = this.store.listVersions(String(pkg.name));
        const latest = latestVersion(versions);
        const state = latest ? this.effectiveReviewState(latest) : null;
        return {
          ...pkg,
          latestPublishedVersion: latest?.version ?? null,
          reviewStatus: state?.reviewStatus ?? "unreviewed",
          reviewNote: state?.review?.note ?? null,
          reviewer: state?.review?.reviewer ?? null,
          reviewedAt: state?.reviewed ? state.review?.updatedAt ?? null : null,
          reviewUpdatedAt: state?.review?.updatedAt ?? null,
        };
      });
  }

  recordInstall(
    name: string,
    version: string,
    user: AuthUser | null | undefined,
    options: { source?: unknown; fromVersion?: unknown } = {},
  ): {
    installs: number;
    downloadUrl: string;
    steps: string[];
    packageType: PackageType;
    version: string;
    digest: string;
    reviewed: boolean;
    reviewedAt: string | null;
    source?: string;
    fromVersion?: string;
  } {
    const author = this.requireUser(user);
    const row = this.requireVersion(name, version);
    const source = typeof options.source === "string" && options.source.trim() ? options.source.trim().slice(0, 64) : null;
    const fromVersion =
      typeof options.fromVersion === "string" && options.fromVersion.trim() ? options.fromVersion.trim().slice(0, 64) : null;
    const reviewed = this.isVersionReviewed(row);
    const review = this.store.getReview(row.packageName, row.version);
    const meta = this.store.incrementPackageStat(row.packageName, "installs", 1);
    this.store.recordAudit({
      actor: author.username,
      action: "package.installed",
      targetType: "package",
      targetId: `${row.packageName}@${row.version}`,
      detail: {
        packageType: row.packageType,
        digest: row.digest,
        reviewed,
        ...(source ? { source } : {}),
        ...(fromVersion ? { fromVersion } : {}),
      },
    });
    const apkg = row.packageType === "apkg";
    return {
      installs: meta.installs,
      downloadUrl: `/api/v1/packages/${encodeURIComponent(row.packageName)}/versions/${encodeURIComponent(row.version)}/export`,
      packageType: row.packageType,
      version: row.version,
      digest: row.digest,
      reviewed,
      reviewedAt: reviewed && review ? review.updatedAt : null,
      ...(source ? { source } : {}),
      ...(fromVersion ? { fromVersion } : {}),
      steps: apkg
        ? [
            "点击「下载加密包」保存 .apkg 文件（仅提供密文包，不提供明文导出）。",
            "打开 pi-web：设置 → Agents 管理 → 上传模板，选择刚下载的 .apkg 文件。",
            "在项目菜单选择「套用配置模板…」，或新建项目时选择该配置包即可使用；导入受许可有效期/次数约束。",
          ]
        : [
            "点击「下载配置包」保存 zip 文件。",
            "打开 pi-web：设置 → Agents 管理 → 上传模板，选择刚下载的 zip。",
            "在项目菜单选择「套用配置模板…」，或新建项目时选择该配置包即可使用。",
          ],
    };
  }

  /** Record an install of the latest officially reviewed release (WebUI direct install/update). */
  recordReviewedInstall(
    name: string,
    user: AuthUser | null | undefined,
    options: { source?: unknown; fromVersion?: unknown } = {},
  ): ReturnType<HubService["recordInstall"]> {
    const { version } = this.reviewedRelease(name);
    return this.recordInstall(name, version.version, user, { ...options, source: options.source ?? "reviewed-feed" });
  }

  getImport(id: string): ImportRow {
    const row = this.store.getImport(id);
    if (!row) throw new ServiceError(404, "import not found");
    return row;
  }

  describeImport(id: string): { import: ImportRow; validation?: BundleValidationReport } {
    const row = this.store.getImport(id);
    if (!row) throw new ServiceError(404, "import not found");
    let validation: BundleValidationReport | undefined;
    if (row.stagedRef) {
      const stagedDir = join(this.stagingRoot, row.stagedRef);
      if (existsSync(stagedDir)) {
        const loaded = loadBundleFromDirectory(stagedDir);
        if (loaded.draft) validation = validateBundleDraft(loaded.draft);
      }
    }
    return { import: row, ...(validation ? { validation } : {}) };
  }

  listImports(limit = 100): ImportRow[] {
    return this.store.listImports(limit);
  }

  discardImport(id: string, actor = "local"): ImportRow {
    const row = this.store.getImport(id);
    if (!row) throw new ServiceError(404, "import not found");
    if (row.status === "applied") throw new ServiceError(409, "cannot discard an applied import");
    if (row.stagedRef) {
      const stagedDir = join(this.stagingRoot, row.stagedRef);
      if (existsSync(stagedDir)) rmSync(stagedDir, { recursive: true, force: true });
    }
    const updated = this.store.updateImport(id, { status: "discarded" });
    this.store.recordAudit({ actor, action: "import.discarded", targetType: "import", targetId: id });
    return updated!;
  }

  applyImport(id: string, options: { publish?: boolean; replace?: boolean; actor?: string } = {}): {
    import: ImportRow;
    version: VersionRow;
    validation: BundleValidationReport;
  } {
    const actor = options.actor ?? "local";
    const row = this.store.getImport(id);
    if (!row) throw new ServiceError(404, "import not found");
    if (row.status === "discarded") throw new ServiceError(409, "import was discarded");
    if (!row.stagedRef) throw new ServiceError(409, "import has no staged bundle");
    const stagedDir = join(this.stagingRoot, row.stagedRef);
    if (!existsSync(stagedDir)) {
      if (row.status === "applied" && row.packageName && row.packageVersion) {
        const existing = this.store.getVersion(row.packageName, row.packageVersion);
        if (existing) {
          return { import: row, version: existing, validation: validateBundleDraft(this.artifacts.loadDraft(existing.artifactRef)) };
        }
      }
      throw new ServiceError(409, "staged bundle is no longer available; re-import the source");
    }
    const loaded = loadBundleFromDirectory(stagedDir);
    if (!loaded.draft || loaded.issues.some((issue) => issue.severity === "error" && issue.code === "bundle-declaration-invalid")) {
      throw new ServiceError(422, "staged bundle is unreadable", { code: "import_unreadable", details: loaded.issues });
    }
    const validation = validateBundleDraft(loaded.draft);
    if (!validation.ok) {
      throw new ServiceError(422, "bundle validation failed; fix errors before applying", {
        code: "validation_failed",
        details: validation,
      });
    }
    const digest = draftDigest(loaded.draft);
    if (row.digest && row.digest !== digest) {
      throw new ServiceError(409, "staged bundle changed since preview; re-import", { code: "staging_digest_mismatch" });
    }
    const pkg = loaded.draft.package;
    if (!pkg.name || !pkg.version || !pkg.title) throw new ServiceError(422, "bundle declaration is incomplete");
    const existing = this.store.getVersion(pkg.name, pkg.version);
    if (existing && existing.digest !== digest && !options.replace) {
      throw new ServiceError(409, `version ${pkg.name}@${pkg.version} already exists with a different digest; pass replace=true to overwrite`, {
        code: "version_exists",
        details: { existingDigest: existing.digest },
      });
    }
    const artifact = this.artifacts.writeDraft(loaded.draft);
    const status: VersionRow["status"] = options.publish ? "published" : existing?.status ?? "draft";
    const now = nowIso();
    const version = this.store.saveVersion({
      ...(existing ? { id: existing.id } : {}),
      packageName: pkg.name,
      version: pkg.version,
      channel: pkg.channel ?? "stable",
      title: pkg.title,
      description: pkg.description ?? null,
      manifest: pkg as unknown as Record<string, unknown>,
      source: pkg.source ? (pkg.source as unknown as Record<string, unknown>) : null,
      digest: artifact.digest,
      artifactRef: artifact.digest,
      status,
      report: row.report,
      createdAt: existing?.createdAt ?? now,
      publishedAt: status === "published" ? existing?.publishedAt ?? now : existing?.publishedAt ?? null,
    });
    this.store.upsertPackage(pkg.name, pkg.title, pkg.description ?? null);
    if (!this.store.getPackageMeta(pkg.name)) {
      this.store.ensurePackageMeta(
        pkg.name,
        this.defaultMetaFor(pkg.name, {
          title: pkg.title,
          description: pkg.description,
          tags: pkg.tags,
          skills: this.skillsFromDraft(loaded.draft),
        }),
      );
    }
    const updatedImport = this.store.updateImport(id, {
      status: "applied",
      appliedAt: now,
      digest: artifact.digest,
      packageName: pkg.name,
      packageVersion: pkg.version,
    })!;
    rmSync(stagedDir, { recursive: true, force: true });
    this.store.recordAudit({
      actor,
      action: "import.applied",
      targetType: "package",
      targetId: `${pkg.name}@${pkg.version}`,
      detail: { importId: id, digest: artifact.digest, status, replaced: Boolean(existing) },
    });
    return { import: updatedImport, version, validation };
  }

  // ---------------------------------------------------------- builtins

  /**
   * Load the repository's `seeds/` bundles into the catalog as published
   * built-ins. Idempotent: an existing name@version is never overwritten.
   */
  seedBuiltins(actor = "system:seed"): {
    loaded: Array<{ name: string; version: string; files: number }>;
    skipped: string[];
    failed: Array<{ dir: string; error: string }>;
  } {
    const loaded: Array<{ name: string; version: string; files: number }> = [];
    const skipped: string[] = [];
    const failed: Array<{ dir: string; error: string }> = [];
    if (!existsSync(this.builtinSeedsDir)) return { loaded, skipped, failed };
    let seedCatalog: Record<string, { category?: string; icon?: string; featured?: boolean; reviewed?: boolean }> = {};
    const catalogPath = join(this.builtinSeedsDir, "catalog.json");
    if (existsSync(catalogPath)) {
      try {
        const parsed = JSON.parse(readFileSync(catalogPath, "utf8"));
        if (isRecord(parsed)) seedCatalog = parsed as typeof seedCatalog;
      } catch {
        seedCatalog = {};
      }
    }
    const entries = readdirSync(this.builtinSeedsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const seedDir = join(this.builtinSeedsDir, entry.name);
      if (!existsSync(join(seedDir, ".pi", "bundle.json"))) continue;
      try {
        const loadedBundle = loadBundleFromDirectory(seedDir);
        if (!loadedBundle.draft) throw new Error("seed bundle has no readable declaration");
        const validation = validateBundleDraft(loadedBundle.draft);
        if (!validation.ok) {
          const detail = validation.issues
            .filter((issue) => issue.severity === "error")
            .slice(0, 3)
            .map((issue) => `${issue.code}${issue.path ? `(${issue.path})` : ""}`)
            .join(", ");
          throw new Error(`seed validation failed: ${detail}`);
        }
        const draft = loadedBundle.draft;
        const pkg = draft.package;
        if (!pkg.name || !pkg.version || !pkg.title) throw new Error("seed declaration incomplete");
        const skills = this.skillsFromDraft(draft);
        const catalogEntry = isRecord(seedCatalog[entry.name]) ? seedCatalog[entry.name] : {};
        const category = isKnownCategory(catalogEntry.category)
          ? catalogEntry.category
          : inferCategory({
              name: pkg.name,
              title: pkg.title,
              description: pkg.description,
              tags: pkg.tags,
              skills,
            });
        const icon = typeof catalogEntry.icon === "string" && catalogEntry.icon ? catalogEntry.icon.slice(0, 16) : defaultIconForCategory(category);
        const seedMeta = {
          ownerId: 0,
          ownerUsername: "AgentHUB 官方",
          category,
          icon,
          featured: catalogEntry.featured === true,
        };
        const existingMeta = this.store.getPackageMeta(pkg.name);
        if (!existingMeta) {
          this.store.ensurePackageMeta(pkg.name, seedMeta);
        } else if (existingMeta.ownerId === 0) {
          this.store.updatePackageMeta(pkg.name, {
            ownerUsername: seedMeta.ownerUsername,
            category: seedMeta.category,
            icon: seedMeta.icon,
            featured: seedMeta.featured,
          });
        }
        const existingSeedVersion = this.store.getVersion(pkg.name, pkg.version);
        if (existingSeedVersion) {
          if ((existingMeta?.ownerId === 0 || !existingMeta) && catalogEntry.reviewed !== false) {
            this.store.ensureReviewApproved({
              packageName: existingSeedVersion.packageName,
              version: existingSeedVersion.version,
              digest: existingSeedVersion.digest,
              reviewer: "AgentHUB 官方",
              note: "内置种子包自动审核",
            });
          }
          skipped.push(`${pkg.name}@${pkg.version}`);
          continue;
        }
        const existingPackage = this.store.getPackage(pkg.name);
        const artifact = this.artifacts.writeDraft(draft);
        const now = nowIso();
        const report = {
          schemaVersion: 1,
          detectedFormat: "internal-bundle",
          generatedAt: now,
          source: { path: `builtin:${entry.name}`, digest: `sha256:${artifact.digest}` },
          package: { name: pkg.name, version: pkg.version, title: pkg.title },
          mapped: draft.files.map((file) => ({ from: file.path, to: file.path, kind: "builtin-file" })),
          adapted: [],
          unsupported: [],
          findings: [],
          requiresReview: false,
        };
        const title = pkg.title;
        const description = pkg.description ?? null;
        if (!existingPackage) this.store.upsertPackage(pkg.name, title, description);
        this.store.saveVersion({
          packageName: pkg.name,
          version: pkg.version,
          channel: pkg.channel ?? "stable",
          title,
          description,
          manifest: pkg as unknown as Record<string, unknown>,
          source: pkg.source
            ? (pkg.source as unknown as Record<string, unknown>)
            : { format: "agenthub-builtin", originalName: entry.name, originalVersion: pkg.version },
          digest: artifact.digest,
          artifactRef: artifact.digest,
          status: "published",
          report: report as unknown as Record<string, unknown>,
          createdAt: now,
          publishedAt: now,
        });
        if (catalogEntry.reviewed !== false) {
          this.store.ensureReviewApproved({
            packageName: pkg.name,
            version: pkg.version,
            digest: artifact.digest,
            reviewer: "AgentHUB 官方",
            note: "内置种子包自动审核",
          });
        }
        loaded.push({ name: pkg.name, version: pkg.version, files: draft.files.length });
        this.store.recordAudit({
          actor,
          action: "seed.builtin_loaded",
          targetType: "package",
          targetId: `${pkg.name}@${pkg.version}`,
          detail: { dir: entry.name, digest: artifact.digest, files: draft.files.length },
        });
      } catch (error) {
        failed.push({ dir: entry.name, error: error instanceof Error ? error.message : String(error) });
      }
    }
    return { loaded, skipped, failed };
  }

  // ----------------------------------------------------------- packages

  listPackages(
    query: { q?: string; tag?: string; status?: string; category?: string; sort?: string; reviewed?: boolean | string } = {},
  ): Array<Record<string, unknown>> {
    const q = query.q?.trim();
    const onlyReviewed = query.reviewed === true || query.reviewed === "1" || query.reviewed === "true";
    const all = this.store.listAllVersions();
    const scored: Array<{ score: number; hot: number; latestCreatedAt: string; item: Record<string, unknown> }> = [];
    for (const pkg of this.store.listPackages()) {
      const versions = all.filter((row) => row.packageName.toLowerCase() === pkg.name.toLowerCase());
      const filtered = query.status ? versions.filter((row) => row.status === query.status) : versions;
      if (filtered.length === 0) continue;
      const tags = new Set<string>();
      const prompts = new Set<string>();
      let whenToUse = "";
      let source: Record<string, unknown> | null = null;
      for (const version of versions) {
        const manifestTags = version.manifest.tags;
        if (Array.isArray(manifestTags)) for (const tag of manifestTags) if (typeof tag === "string") tags.add(tag);
      }
      const latest = latestVersion(filtered);
      const latestReviewed = Boolean(latest && this.isVersionReviewed(latest));
      const latestReview = latestReviewed && latest ? this.store.getReview(latest.packageName, latest.version) : null;
      const latestManifest = latest?.manifest ?? {};
      const latestTags = latestManifest.tags;
      if (Array.isArray(latestTags)) for (const tag of latestTags) if (typeof tag === "string") tags.add(tag);
      const latestPrompts = latestManifest.prompts;
      if (Array.isArray(latestPrompts)) {
        for (const prompt of latestPrompts) if (typeof prompt === "string") prompts.add(prompt);
      }
      if (typeof latestManifest.whenToUse === "string") whenToUse = latestManifest.whenToUse;
      if (latest?.source) source = latest.source;
      else if (latestManifest.source && typeof latestManifest.source === "object" && !Array.isArray(latestManifest.source)) {
        source = latestManifest.source as Record<string, unknown>;
      }
      const skills = new Set<string>();
      if (latest?.packageType === "apkg") {
        const storedSkills = latest.apkgMeta?.skills;
        if (Array.isArray(storedSkills)) for (const skill of storedSkills) if (typeof skill === "string") skills.add(skill);
      } else if (latest) {
        try {
          for (const file of this.artifacts.listFiles(latest.artifactRef)) {
            const parts = file.split("/");
            if (parts.length === 4 && parts[0] === ".pi" && parts[1] === "skills" && parts[3].toLowerCase() === "skill.md") {
              skills.add(parts[2]);
            }
          }
        } catch {
          // artifact scanning is best-effort for search decoration
        }
      }
      let meta = this.store.getPackageMeta(pkg.name);
      if (!meta) {
        meta = this.store.ensurePackageMeta(
          pkg.name,
          this.defaultMetaFor(pkg.name, {
            title: latest?.title ?? pkg.title,
            description: latest?.description ?? pkg.description,
            tags: [...tags],
            skills: [...skills],
          }),
        );
      }
      const effectiveTitle = meta.titleOverride ?? latest?.title ?? pkg.title;
      const effectiveDescription = meta.descriptionOverride ?? latest?.description ?? pkg.description;
      const effectiveTags = meta.tagsOverride ?? [...tags].sort();
      if (query.tag && !effectiveTags.includes(query.tag)) continue;
      if (query.category && meta.category !== query.category) continue;
      if (onlyReviewed && !latestReviewed) continue;
      const fields = [
        { text: pkg.name, weight: 100 },
        { text: effectiveTitle, weight: 80 },
        { text: effectiveTags.join(" "), weight: 60 },
        { text: [...skills].join(" "), weight: 45 },
        { text: whenToUse, weight: 40 },
        { text: effectiveDescription ?? "", weight: 30 },
        { text: [...prompts].join(" "), weight: 20 },
        { text: source ? `${String(source.originalName ?? "")} ${String(source.uri ?? "")}` : "", weight: 10 },
      ];
      const score = q ? scoreQuery(q, fields) : 0;
      if (q && score === 0) continue;
      const hot = (meta.featured ? 1000 : 0) + meta.downloads * 2 + meta.installs * 3 + meta.likes * 5;
      scored.push({
        score,
        hot,
        latestCreatedAt: latest?.createdAt ?? pkg.createdAt,
        item: {
          name: pkg.name,
          title: effectiveTitle,
          description: effectiveDescription,
          icon: meta.icon ?? defaultIconForCategory(meta.category),
          category: meta.category,
          categoryName: categoryById(meta.category).name,
          ownerId: meta.ownerId,
          ownerName: meta.ownerUsername,
          ownerUsername: meta.ownerUsername,
          official: meta.ownerId === 0,
          packageType: latest?.packageType ?? meta.packageType,
          encrypted: (latest?.packageType ?? meta.packageType) === "apkg",
          featured: meta.featured,
          downloads: meta.downloads,
          installs: meta.installs,
          likes: meta.likes,
          tags: effectiveTags,
          whenToUse: whenToUse || null,
          prompts: [...prompts],
          skills: [...skills].sort(),
          source,
          latestVersion: latest?.version ?? null,
          latestStatus: latest?.status ?? null,
          latestPackageType: latest?.packageType ?? "plain",
          reviewed: latestReviewed,
          reviewedVersion: latestReviewed && latest ? latest.version : null,
          reviewedAt: latestReviewed && latestReview ? latestReview.updatedAt : null,
          versionCount: versions.length,
          createdAt: pkg.createdAt,
          updatedAt: pkg.updatedAt,
          ...(q ? { score } : {}),
          versions: filtered
            .slice()
            .sort((a, b) => compareVersions(a.version, b.version))
            .map((row) => ({
              version: row.version,
              status: row.status,
              packageType: row.packageType,
              digest: row.digest,
              reviewed: this.isVersionReviewed(row),
              createdAt: row.createdAt,
              publishedAt: row.publishedAt,
            })),
        },
      });
    }
    const mode = query.sort ?? "recommended";
    scored.sort((a, b) => {
      if (q && a.score !== b.score) return b.score - a.score;
      if (mode === "new") return b.latestCreatedAt.localeCompare(a.latestCreatedAt) || String(a.item.name).localeCompare(String(b.item.name));
      if (mode === "downloads") {
        return (
          Number(b.item.downloads) - Number(a.item.downloads) ||
          Number(b.item.installs) - Number(a.item.installs) ||
          String(a.item.name).localeCompare(String(b.item.name))
        );
      }
      if (mode === "likes") return Number(b.item.likes) - Number(a.item.likes) || String(a.item.name).localeCompare(String(b.item.name));
      return b.hot - a.hot || String(a.item.name).localeCompare(String(b.item.name));
    });
    return scored.map((entry) => entry.item);
  }

  /** Ranked agent-bundle search for WebUI / integration clients. */
  searchPackages(query: {
    q?: string;
    tag?: string;
    status?: string;
    category?: string;
    sort?: string;
    limit?: number;
    reviewed?: boolean | string;
  } = {}): {
    query: string;
    total: number;
    limit: number;
    items: Array<Record<string, unknown>>;
  } {
    const limitRaw = typeof query.limit === "number" ? query.limit : Number(query.limit ?? 20);
    const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, Math.floor(limitRaw))) : 20;
    const all = this.listPackages({
      q: query.q,
      tag: query.tag,
      status: query.status,
      category: query.category,
      sort: query.sort,
      reviewed: query.reviewed,
    });
    return {
      query: (query.q ?? "").trim(),
      total: all.length,
      limit,
      items: all.slice(0, limit),
    };
  }

  getPackage(name: string, user?: AuthUser | null): {
    package: PackageRow & Record<string, unknown>;
    versions: Array<VersionRow & { reviewed: boolean; reviewedAt: string | null }>;
  } {
    const pkg = this.store.getPackage(name);
    const versions = this.store.listVersions(name);
    if (!pkg && versions.length === 0) throw new ServiceError(404, `package not found: ${name}`);
    const first = versions[0];
    const pkgRow: PackageRow = pkg ?? {
      name: first?.packageName ?? name,
      title: first?.title ?? name,
      description: first?.description ?? null,
      createdAt: first?.createdAt ?? nowIso(),
      updatedAt: first?.createdAt ?? nowIso(),
    };
    const sorted = versions.slice().sort((a, b) => compareVersions(a.version, b.version));
    const latest = latestVersion(versions);
    const latestReviewed = Boolean(latest && this.isVersionReviewed(latest));
    const latestReview = latestReviewed && latest ? this.store.getReview(latest.packageName, latest.version) : null;
    const latestManifest = latest?.manifest ?? {};
    const tags = new Set<string>();
    for (const version of versions) {
      const manifestTags = version.manifest.tags;
      if (Array.isArray(manifestTags)) for (const tag of manifestTags) if (typeof tag === "string") tags.add(tag);
    }
    const skills = new Set<string>();
    if (latest?.packageType === "apkg") {
      const storedSkills = latest.apkgMeta?.skills;
      if (Array.isArray(storedSkills)) for (const skill of storedSkills) if (typeof skill === "string") skills.add(skill);
    } else if (latest) {
      try {
        for (const file of this.artifacts.listFiles(latest.artifactRef)) {
          const parts = file.split("/");
          if (parts.length === 4 && parts[0] === ".pi" && parts[1] === "skills" && parts[3].toLowerCase() === "skill.md") {
            skills.add(parts[2]);
          }
        }
      } catch {
        // ignore
      }
    }
    let meta = this.store.getPackageMeta(pkgRow.name);
    if (!meta) {
      meta = this.store.ensurePackageMeta(
        pkgRow.name,
        this.defaultMetaFor(pkgRow.name, {
          title: latest?.title ?? pkgRow.title,
          description: latest?.description ?? pkgRow.description,
          tags: [...tags],
          skills: [...skills],
        }),
      );
    }
    const effectiveTitle = meta.titleOverride ?? latest?.title ?? pkgRow.title;
    const effectiveDescription = meta.descriptionOverride ?? latest?.description ?? pkgRow.description;
    const effectiveTags = meta.tagsOverride ?? [...tags].sort();
    const prompts = Array.isArray(latestManifest.prompts)
      ? latestManifest.prompts.filter((item): item is string => typeof item === "string")
      : [];
    const whenToUse = typeof latestManifest.whenToUse === "string" ? latestManifest.whenToUse : null;
    const source = latest?.source ?? null;
    const packageView: PackageRow & Record<string, unknown> = {
      ...pkgRow,
      name: pkgRow.name,
      title: effectiveTitle,
      description: effectiveDescription,
      icon: meta.icon ?? defaultIconForCategory(meta.category),
      category: meta.category,
      categoryName: categoryById(meta.category).name,
      ownerId: meta.ownerId,
      ownerName: meta.ownerUsername,
      ownerUsername: meta.ownerUsername,
      official: meta.ownerId === 0,
      packageType: latest?.packageType ?? meta.packageType,
      encrypted: (latest?.packageType ?? meta.packageType) === "apkg",
      latestVersion: latest?.version ?? null,
      reviewed: latestReviewed,
      reviewedVersion: latestReviewed && latest ? latest.version : null,
      reviewedAt: latestReviewed && latestReview ? latestReview.updatedAt : null,
      featured: meta.featured,
      downloads: meta.downloads,
      installs: meta.installs,
      likes: meta.likes,
      tags: effectiveTags,
      whenToUse,
      prompts,
      skills: [...skills].sort(),
      source,
      liked: user ? this.store.isPackageLiked(pkgRow.name, user.id) : false,
      isOwner: user ? user.role === "admin" || meta.ownerId === user.id : false,
    };
    return { package: packageView, versions: sorted.map((row) => this.decoratedVersion(row)) };
  }

  private requireVersion(name: string, version: string): VersionRow {
    const row = this.store.getVersion(name, version);
    if (!row) throw new ServiceError(404, `package version not found: ${name}@${version}`);
    return row;
  }

  getVersionRow(name: string, version: string): VersionRow {
    return this.requireVersion(name, version);
  }

  private validationForVersion(row: VersionRow): BundleValidationReport {
    if (row.packageType !== "apkg") return validateBundleDraft(this.artifacts.loadDraft(row.artifactRef));
    const stored = row.report;
    if (stored && typeof stored === "object" && Array.isArray((stored as { issues?: unknown }).issues)) {
      return stored as unknown as BundleValidationReport;
    }
    return {
      schemaVersion: 1,
      ok: true,
      checkedAt: nowIso(),
      package: { name: row.packageName, title: row.title, version: row.version },
      issues: [
        {
          code: "apkg-opaque",
          severity: "info",
          message: "加密 APKG 包仅解析明文头；不保存、不导出明文内容",
        },
      ],
      summary: { errors: 0, warnings: 0, infos: 1, files: 0, bytes: Number(row.apkgMeta?.bytes ?? 0) },
    };
  }

  getVersionDetail(name: string, version: string): {
    version: VersionRow & { reviewed: boolean; reviewedAt: string | null };
    files: string[];
    filesWithheld?: boolean;
    validation: BundleValidationReport;
    apkg?: Record<string, unknown> | null;
  } {
    const row = this.requireVersion(name, version);
    const decorated = this.decoratedVersion(row);
    if (row.packageType === "apkg") {
      return {
        version: decorated,
        files: [],
        filesWithheld: true,
        validation: this.validationForVersion(row),
        apkg: row.apkgMeta,
      };
    }
    const draft = this.artifacts.loadDraft(row.artifactRef);
    return {
      version: decorated,
      files: this.artifacts.listFiles(row.artifactRef),
      validation: validateBundleDraft(draft),
      apkg: null,
    };
  }

  validateVersion(name: string, version: string, actor = "local"): BundleValidationReport {
    const row = this.requireVersion(name, version);
    const report = this.validationForVersion(row);
    this.store.recordAudit({
      actor,
      action: "validation.run",
      targetType: "package",
      targetId: `${name}@${version}`,
      outcome: report.ok ? "success" : "failure",
      detail: { errors: report.summary.errors, warnings: report.summary.warnings, packageType: row.packageType },
    });
    return report;
  }

  getVersionFile(name: string, version: string, relativePath: string): { path: string; size: number; content?: string; base64?: string } {
    const row = this.requireVersion(name, version);
    if (row.packageType === "apkg") {
      throw new ServiceError(403, "加密 APKG 配置包不提供明文文件预览", { code: "encrypted_package" });
    }
    let file: { path: string; content: Buffer };
    try {
      file = this.artifacts.readFile(row.artifactRef, relativePath);
    } catch (error) {
      throw new ServiceError(404, error instanceof Error ? error.message : String(error));
    }
    if (file.content.length > 2 * 1024 * 1024) throw new ServiceError(413, "file is too large for inline preview (>2MB)");
    if (isProbablyText(file.content)) {
      return { path: file.path, size: file.content.length, content: file.content.toString("utf8") };
    }
    return { path: file.path, size: file.content.length, base64: file.content.toString("base64") };
  }

  publishVersion(name: string, version: string, actor = "local"): VersionRow {
    const row = this.requireVersion(name, version);
    const validation = this.validationForVersion(row);
    if (!validation.ok) {
      throw new ServiceError(422, "bundle validation failed; cannot publish", { code: "validation_failed", details: validation });
    }
    const updated = this.store.updateVersionStatus(name, version, "published")!;
    this.store.recordAudit({ actor, action: "package.published", targetType: "package", targetId: `${name}@${version}` });
    return updated;
  }

  deprecateVersion(name: string, version: string, actor = "local"): VersionRow {
    this.requireVersion(name, version);
    const updated = this.store.updateVersionStatus(name, version, "deprecated")!;
    this.store.recordAudit({ actor, action: "package.deprecated", targetType: "package", targetId: `${name}@${version}` });
    return updated;
  }

  async exportVersionZip(name: string, version: string, actor = "local"): Promise<{ filename: string; buffer: Buffer }> {
    const row = this.requireVersion(name, version);
    let filename: string;
    let buffer: Buffer;
    if (row.packageType === "apkg") {
      filename = `${name}-${version}.apkg`;
      buffer = this.apkgArtifacts.get(row.digest);
    } else {
      filename = `${name}-${version}.zip`;
      buffer = await this.artifacts.zip(row.artifactRef);
    }
    this.store.incrementPackageStat(row.packageName, "downloads", 1);
    this.store.recordAudit({
      actor,
      action: "package.exported",
      targetType: "package",
      targetId: `${name}@${version}`,
      detail: { packageType: row.packageType },
    });
    return { filename, buffer };
  }

  async exportPackagesZip(items: Array<{ name?: unknown; version?: unknown }>, actor = "local"): Promise<{ filename: string; buffer: Buffer }> {
    if (!Array.isArray(items) || items.length === 0) throw badRequest("items must be a non-empty array of { name, version? }");
    const resolved: Array<{ name: string; version: VersionRow }> = [];
    for (const item of items) {
      if (!isRecord(item) || typeof item.name !== "string" || !item.name.trim()) throw badRequest("each export item needs a package name");
      const name = item.name.trim();
      let versionRow: VersionRow | null = null;
      if (typeof item.version === "string" && item.version.trim()) {
        versionRow = this.store.getVersion(name, item.version.trim());
        if (!versionRow) throw new ServiceError(404, `package version not found: ${name}@${item.version}`);
      } else {
        versionRow = latestVersion(this.store.listVersions(name));
        if (!versionRow) throw new ServiceError(404, `package not found: ${name}`);
      }
      resolved.push({ name: versionRow.packageName, version: versionRow });
    }
    const zip = new JSZip();
    const fixedDate = new Date("2020-01-01T00:00:00Z");
    const manifest: Array<Record<string, unknown>> = [];
    for (const { name, version } of resolved) {
      if (version.packageType === "apkg") {
        const bytes = this.apkgArtifacts.get(version.digest);
        zip.file(`${name}/${version.version}/${name}-${version.version}.apkg`, bytes, { date: fixedDate });
        manifest.push({
          name,
          version: version.version,
          title: version.title,
          description: version.description,
          digest: version.digest,
          status: version.status,
          packageType: "apkg",
          fileName: `${name}-${version.version}.apkg`,
          source: version.source,
        });
        continue;
      }
      const draft = this.artifacts.loadDraft(version.artifactRef);
      zip.file(`${name}/${version.version}/.pi/bundle.json`, `${JSON.stringify(draft.package, null, 2)}\n`, { date: fixedDate });
      for (const file of draft.files) {
        const safe = normalizeBundlePath(file.path);
        if (safe === ".pi/bundle.json") continue;
        zip.file(`${name}/${version.version}/${safe}`, typeof file.content === "string" ? Buffer.from(file.content, "utf8") : Buffer.from(file.content), {
          date: fixedDate,
        });
      }
      manifest.push({
        name,
        version: version.version,
        title: version.title,
        description: version.description,
        digest: version.digest,
        status: version.status,
        packageType: "plain",
        source: version.source,
      });
    }
    zip.file(
      "release.json",
      `${JSON.stringify({ schemaVersion: 1, generatedAt: nowIso(), packages: manifest }, null, 2)}\n`,
      { date: fixedDate },
    );
    const buffer = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
    this.store.recordAudit({
      actor,
      action: "packages.exported",
      targetType: "export",
      detail: { packages: manifest.map((item) => `${item.name}@${item.version}`) },
    });
    return { filename: `agenthub-export-${new Date().toISOString().slice(0, 10)}.zip`, buffer };
  }

  // -------------------------------------------------------- connections

  private requireVault(): SecretVault {
    if (!this.vault) {
      throw new ServiceError(400, "AGENTHUB_MASTER_KEY is not configured; cannot store connection API keys", {
        code: "master_key_missing",
      });
    }
    return this.vault;
  }

  private connectionView(row: ConnectionRow): Record<string, unknown> {
    let hasKey = false;
    let keyHint: string | undefined;
    if (row.secretRef) {
      const ciphertext = this.store.getSecret(row.secretRef);
      hasKey = Boolean(ciphertext);
      if (ciphertext && this.vault) {
        try {
          keyHint = secretHint(this.vault.decrypt(ciphertext));
        } catch {
          hasKey = false;
        }
      }
    }
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      baseUrl: row.baseUrl,
      hasKey,
      ...(keyHint ? { keyHint } : {}),
      defaultProjectId: row.defaultProjectId,
      defaultMode: row.defaultMode,
      purposes: row.purposes,
      limits: row.limits,
      enabled: row.enabled,
      lastHealth: row.lastHealth,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private validateConnectionKind(kind: unknown): string {
    const value = kind === undefined ? "pi-web" : kind;
    if (value === "pi-web") return "pi-web";
    if (value === "fake" && this.connectorFactory !== undefined && this.allowFakeLookup()) return "fake";
    throw new ServiceError(400, `unsupported connection kind: ${String(value)}`);
  }

  private fakeAllowed = false;
  private allowFakeLookup(): boolean {
    return this.fakeAllowed;
  }

  setAllowFake(on: boolean): void {
    this.fakeAllowed = on;
  }

  private requireConnection(view: { id: string } | null, id: string): ConnectionRow {
    if (!view) throw new ServiceError(404, `connection not found: ${id}`);
    return this.store.getConnection(id)!;
  }

  listConnections(): Array<Record<string, unknown>> {
    return this.store.listConnections().map((row) => this.connectionView(row));
  }

  getConnection(id: string): Record<string, unknown> {
    const row = this.store.getConnection(id);
    if (!row) throw new ServiceError(404, `connection not found: ${id}`);
    return this.connectionView(row);
  }

  createConnection(input: ConnectionInput, actor = "local"): Record<string, unknown> {
    if (!isRecord(input)) throw badRequest("connection body must be an object");
    if (typeof input.name !== "string" || !input.name.trim()) throw badRequest("name is required");
    const kind = this.validateConnectionKind(input.kind);
    const baseUrl = normalizeBaseUrl(input.baseUrl);
    const purposes = normalizePurposes(input.purposes);
    const limits = normalizeLimits(input.limits);
    const enabled = input.enabled === undefined ? true : Boolean(input.enabled);
    const defaultProjectId =
      input.defaultProjectId === undefined || input.defaultProjectId === null
        ? null
        : typeof input.defaultProjectId === "string"
          ? input.defaultProjectId.trim() || null
          : (() => {
              throw badRequest("defaultProjectId must be a string");
            })();
    const defaultMode =
      input.defaultMode === undefined || input.defaultMode === null
        ? null
        : typeof input.defaultMode === "string"
          ? input.defaultMode.trim() || null
          : (() => {
              throw badRequest("defaultMode must be a string");
            })();
    let secretRef: string | null = null;
    let encrypted: string | null = null;
    if (typeof input.apiKey === "string" && input.apiKey.trim()) {
      const vault = this.requireVault();
      encrypted = vault.encrypt(input.apiKey.trim());
    } else if (input.apiKey !== undefined && input.apiKey !== null && typeof input.apiKey !== "string") {
      throw badRequest("apiKey must be a string");
    }
    const id = globalThis.crypto.randomUUID();
    if (encrypted) {
      secretRef = `conn:${id}`;
      this.store.putSecret(secretRef, encrypted);
    }
    const row = this.store.createConnection({
      id,
      name: input.name.trim(),
      kind,
      baseUrl,
      secretRef,
      defaultProjectId,
      defaultMode,
      purposes,
      limits,
      enabled,
      lastHealth: null,
    });
    this.store.recordAudit({
      actor,
      action: "connection.created",
      targetType: "connection",
      targetId: id,
      detail: { kind, baseUrl, hasKey: Boolean(secretRef), purposes },
    });
    return this.connectionView(row);
  }

  updateConnection(id: string, input: ConnectionInput, actor = "local"): Record<string, unknown> {
    const existing = this.store.getConnection(id);
    if (!existing) throw new ServiceError(404, `connection not found: ${id}`);
    if (!isRecord(input)) throw badRequest("connection body must be an object");
    const patch: Partial<Omit<ConnectionRow, "id" | "createdAt" | "updatedAt">> = {};
    if (input.name !== undefined) {
      if (typeof input.name !== "string" || !input.name.trim()) throw badRequest("name must be a non-empty string");
      patch.name = input.name.trim();
    }
    if (input.kind !== undefined) patch.kind = this.validateConnectionKind(input.kind);
    if (input.baseUrl !== undefined) patch.baseUrl = normalizeBaseUrl(input.baseUrl);
    if (input.defaultProjectId !== undefined) {
      if (input.defaultProjectId !== null && typeof input.defaultProjectId !== "string") throw badRequest("defaultProjectId must be a string or null");
      patch.defaultProjectId = typeof input.defaultProjectId === "string" ? input.defaultProjectId.trim() || null : null;
    }
    if (input.defaultMode !== undefined) {
      if (input.defaultMode !== null && typeof input.defaultMode !== "string") throw badRequest("defaultMode must be a string or null");
      patch.defaultMode = typeof input.defaultMode === "string" ? input.defaultMode.trim() || null : null;
    }
    if (input.purposes !== undefined) patch.purposes = normalizePurposes(input.purposes);
    if (input.limits !== undefined) patch.limits = normalizeLimits(input.limits, existing.limits);
    if (input.enabled !== undefined) patch.enabled = Boolean(input.enabled);

    if (input.clearApiKey === true) {
      if (existing.secretRef) this.store.deleteSecret(existing.secretRef);
      patch.secretRef = null;
    } else if (typeof input.apiKey === "string" && input.apiKey.trim()) {
      const vault = this.requireVault();
      const ref = existing.secretRef ?? `conn:${id}`;
      this.store.putSecret(ref, vault.encrypt(input.apiKey.trim()));
      patch.secretRef = ref;
    }
    const updated = this.store.updateConnection(id, patch)!;
    this.store.recordAudit({
      actor,
      action: input.apiKey !== undefined || input.clearApiKey === true ? "connection.secret_updated" : "connection.updated",
      targetType: "connection",
      targetId: id,
      detail: { hasKey: Boolean(updated.secretRef), fields: Object.keys(patch) },
    });
    return this.connectionView(updated);
  }

  deleteConnection(id: string, actor = "local"): void {
    const row = this.store.getConnection(id);
    if (!row) throw new ServiceError(404, `connection not found: ${id}`);
    if (row.secretRef) this.store.deleteSecret(row.secretRef);
    this.store.deleteConnection(id);
    this.store.recordAudit({ actor, action: "connection.deleted", targetType: "connection", targetId: id });
  }

  private decryptConnectionKey(row: ConnectionRow): string {
    if (!row.secretRef) return "";
    const ciphertext = this.store.getSecret(row.secretRef);
    if (!ciphertext) return "";
    if (!this.vault) throw new ServiceError(500, "secret vault is not configured");
    try {
      return this.vault.decrypt(ciphertext);
    } catch {
      throw new ServiceError(500, "failed to decrypt connection API key");
    }
  }

  private connectorConfigFor(row: ConnectionRow): ConnectorConfig {
    return {
      id: row.id,
      kind: row.kind,
      baseUrl: row.baseUrl,
      apiKey: this.decryptConnectionKey(row),
      defaultProjectId: row.defaultProjectId,
      defaultMode: row.defaultMode,
      limits: row.limits,
    };
  }

  private connectorFor(row: ConnectionRow): AgentConnector {
    const config = this.connectorConfigFor(row);
    return this.connectorFactory(config);
  }

  async testConnection(id: string, actor = "local"): Promise<Record<string, unknown>> {
    const row = this.createOrGetConnectionRow(id);
    let health: Record<string, unknown>;
    try {
      const connector = this.connectorFor(row);
      health = (await connector.testConnection()) as unknown as Record<string, unknown>;
    } catch (error) {
      health = {
        ok: false,
        checkedAt: nowIso(),
        error: error instanceof Error ? error.message : String(error),
      };
    }
    this.store.updateConnection(id, { lastHealth: health });
    this.store.recordAudit({
      actor,
      action: "connection.tested",
      targetType: "connection",
      targetId: id,
      outcome: health.ok === true ? "success" : "failure",
      detail: { ok: health.ok === true, error: health.error },
    });
    return health;
  }

  private createOrGetConnectionRow(id: string): ConnectionRow {
    const row = this.store.getConnection(id);
    if (!row) throw new ServiceError(404, `connection not found: ${id}`);
    return row;
  }

  // --------------------------------------------------------------- runs

  private LAST_SEEN_RUNS = 1000;

  private emitRunEvent(runId: string, type: string, payload: Record<string, unknown>): RunEventRow {
    const row = this.store.appendRunEvent(runId, type, payload);
    this.runEmitters.get(runId)?.emit("event", row);
    return row;
  }

  subscribeRun(runId: string, listener: (event: RunEventRow) => void): () => void {
    let emitter = this.runEmitters.get(runId);
    if (!emitter) {
      emitter = new EventEmitter();
      this.runEmitters.set(runId, emitter);
    }
    emitter.on("event", listener);
    return () => {
      emitter?.off("event", listener);
      if (emitter && emitter.listenerCount("event") === 0) this.runEmitters.delete(runId);
    };
  }

  listRuns(limit = 100): RunRow[] {
    return this.store.listRuns(limit);
  }

  getRun(id: string): RunRow {
    const row = this.store.getRun(id);
    if (!row) throw new ServiceError(404, `run not found: ${id}`);
    return row;
  }

  listRunEvents(id: string, afterSeq = 0): RunEventRow[] {
    this.getRun(id);
    return this.store.listRunEvents(id, afterSeq);
  }

  async waitForRun(id: string, timeoutMs = 60_000): Promise<RunRow> {
    const completion = this.runCompletions.get(id);
    if (completion) {
      await Promise.race([
        completion,
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, timeoutMs);
          timer.unref?.();
        }),
      ]);
    }
    return this.getRun(id);
  }

  private packageContextFor(input: Record<string, unknown>): { context: string; packageInfo?: { name: string; version: string } } {
    const pkgInput = input.package;
    if (!isRecord(pkgInput) || typeof pkgInput.name !== "string" || !pkgInput.name.trim()) return { context: "" };
    const name = pkgInput.name.trim();
    const requested = typeof pkgInput.version === "string" ? pkgInput.version.trim() : "";
    const rows = this.store.listVersions(name);
    const versionRow = requested ? this.store.getVersion(name, requested) : latestVersion(rows);
    if (!versionRow) throw new ServiceError(404, `package not found for context: ${name}${requested ? `@${requested}` : ""}`);
    const draft = this.artifacts.loadDraft(versionRow.artifactRef);
    const lines: string[] = [
      `[AgentHUB package context]`,
      `Package: ${draft.package.name}@${draft.package.version} — ${draft.package.title}`,
      draft.package.description ? `Description: ${draft.package.description}` : "",
      `Files: ${this.artifacts.listFiles(versionRow.artifactRef).join(", ")}`,
    ];
    const candidates = draft.files.filter((file) => file.path === "AGENTS.md" || file.path === "readme.md" || file.path.endsWith("/SKILL.md"));
    let used = 0;
    for (const file of candidates) {
      if (used > 16_000) break;
      const text = clip(textOf(file.content), 4000);
      lines.push(`--- ${file.path} ---\n${text}`);
      used += text.length;
    }
    lines.push(`[End package context]`);
    return { context: lines.filter(Boolean).join("\n"), packageInfo: { name: versionRow.packageName, version: versionRow.version } };
  }

  createRun(input: Record<string, unknown>, actor = "local"): RunRow {
    if (!isRecord(input)) throw badRequest("run body must be an object");
    if (typeof input.connectionId !== "string" || !input.connectionId.trim()) throw badRequest("connectionId is required");
    const connection = this.createOrGetConnectionRow(input.connectionId.trim());
    if (!connection.enabled) throw new ServiceError(409, `connection is disabled: ${connection.id}`);
    const purpose = typeof input.purpose === "string" ? input.purpose : "invoke";
    if (!RUN_PURPOSES.has(purpose as RunPurpose)) throw badRequest(`purpose must be one of: ${[...RUN_PURPOSES].join(", ")}`);
    if (purpose === "fix") throw badRequest("use the fix-proposals endpoint for purpose fix");
    if (!connection.purposes.includes(purpose)) {
      throw new ServiceError(403, `connection is not enabled for purpose "${purpose}"`, { code: "purpose_not_allowed" });
    }
    if (purpose === "runtime-test") {
      if (typeof input.testSuiteId !== "string" && input.spec === undefined) {
        throw badRequest("runtime-test requires testSuiteId or spec");
      }
    } else if (typeof input.prompt !== "string" || !input.prompt.trim()) {
      if (typeof input.message === "string" && input.message.trim()) {
        input = { ...input, prompt: input.message };
      } else {
        throw badRequest("prompt is required");
      }
    }
    const maxConcurrent = typeof connection.limits.maxConcurrentRuns === "number" ? connection.limits.maxConcurrentRuns : 1;
    const active = this.store
      .listRuns(1000)
      .filter((row) => row.connectionId === connection.id && (row.status === "queued" || row.status === "running")).length;
    if (active >= maxConcurrent) {
      throw new ServiceError(429, `connection has reached maxConcurrentRuns (${maxConcurrent})`, { code: "too_many_runs" });
    }

    const storedInput: Record<string, unknown> = { ...input };
    let spec: TestSpec | undefined;
    let suite: TestSuiteRow | null = null;
    if (purpose === "runtime-test") {
      if (typeof input.testSuiteId === "string") {
        suite = this.store.getTestSuite(input.testSuiteId);
        if (!suite) throw new ServiceError(404, `test suite not found: ${input.testSuiteId}`);
        const parsed = parseTestSpec(suite.spec);
        if (!parsed.ok || !parsed.spec) throw new ServiceError(400, "stored test spec is invalid", { details: parsed.problems });
        spec = parsed.spec;
      } else {
        const parsed = parseTestSpec(input.spec);
        if (!parsed.ok || !parsed.spec) throw new ServiceError(400, "invalid test spec", { details: parsed.problems });
        spec = parsed.spec;
      }
      storedInput.spec = spec;
    }

    const run = this.store.createRun({
      connectionId: connection.id,
      purpose,
      status: "queued",
      input: storedInput,
      actor,
    });
    this.store.recordAudit({ actor, action: "run.created", targetType: "run", targetId: run.id, detail: { connectionId: connection.id, purpose } });
    const controller = new AbortController();
    this.activeControllers.set(run.id, controller);
    const completion = this.executeRun(run, connection, { spec, suite, controller }).finally(() => {
      this.activeControllers.delete(run.id);
    });
    this.runCompletions.set(run.id, completion);
    return run;
  }

  private runOutcome(outcome: ConnectorRunResult["outcome"]): RunRow["status"] {
    switch (outcome) {
      case "succeeded":
        return "succeeded";
      case "needs-human":
        return "needs-human";
      case "cancelled":
        return "cancelled";
      default:
        return "failed";
    }
  }

  private async executeRun(
    run: RunRow,
    connection: ConnectionRow,
    extras: { spec?: TestSpec; suite?: TestSuiteRow | null; controller: AbortController },
  ): Promise<void> {
    const startedAt = nowIso();
    this.store.updateRun(run.id, { status: "running", startedAt });
    this.emitRunEvent(run.id, "run.started", { type: "run.started", runId: run.id, connectionId: connection.id, purpose: run.purpose });
    const timeoutMs = typeof connection.limits.timeoutMs === "number" ? connection.limits.timeoutMs : 300_000;
    let terminalEmitted = false;
    const emitCompleted = (outcome: RunRow["status"], summary?: Record<string, unknown>, error?: string): void => {
      if (terminalEmitted) return;
      terminalEmitted = true;
      this.emitRunEvent(run.id, "run.completed", {
        type: "run.completed",
        outcome,
        ...(summary ? { summary } : {}),
        ...(error ? { error } : {}),
      });
    };
    try {
      const connector = this.connectorFor(connection);
      if (run.purpose === "runtime-test") {
        if (!extras.spec) throw new Error("missing test spec");
        const results: TestCaseResult[] = [];
        const suiteResult: TestSuiteResult = await runTestSuite(connector, extras.spec, {
          signal: extras.controller.signal,
          onEvent: async (event, caseId) => {
            if (event.type === "run.completed") return;
            this.emitRunEvent(run.id, event.type, { ...(event as unknown as Record<string, unknown>), caseId });
          },
          onCaseComplete: async (caseResult) => {
            results.push(caseResult);
            this.store.createTestResult({
              runId: run.id,
              suiteId: extras.suite?.id ?? null,
              caseId: caseResult.caseId,
              verdict: caseResult.verdict,
              details: caseResult as unknown as Record<string, unknown>,
            });
            this.emitRunEvent(run.id, "test.case.completed", {
              type: "test.case.completed",
              caseId: caseResult.caseId,
              verdict: caseResult.verdict,
              assertions: caseResult.assertions,
              durationMs: caseResult.durationMs,
              ...(caseResult.error ? { error: caseResult.error } : {}),
            });
          },
        });
        // Ensure caseId is attached to streamed events: runner's onEvent above does not pass caseId through
        // the connector event, so annotate from results is not needed for assertions; events remain readable.
        const status: RunRow["status"] =
          suiteResult.verdict === "passed"
            ? "succeeded"
            : suiteResult.verdict === "needs-human"
              ? "needs-human"
              : "failed";
        const summary = {
          kind: "runtime-test",
          suiteId: extras.suite?.id ?? null,
          suiteName: suiteResult.suiteName,
          verdict: suiteResult.verdict,
          cases: suiteResult.cases,
          totalCases: results.length,
        };
        this.store.updateRun(run.id, {
          status,
          summary,
          error: status === "failed" ? "one or more test cases did not pass" : null,
          endedAt: nowIso(),
        });
        emitCompleted(status, summary, status === "failed" ? "one or more test cases did not pass" : undefined);
        return;
      }

      const packageContext = this.packageContextFor(run.input);
      const userPrompt = typeof run.input.prompt === "string" ? run.input.prompt : "";
      const prompt = packageContext.context ? `${packageContext.context}\n\n${userPrompt}` : userPrompt;
      const uiPolicy = typeof run.input.uiPolicy === "string" ? (run.input.uiPolicy as "deny" | "needs-human" | "auto-approve") : "deny";
      const result = await connector.run({
        prompt,
        timeoutMs,
        uiPolicy,
        signal: extras.controller.signal,
        onSession: async (sessionId) => {
          this.store.updateRun(run.id, { sessionId });
          this.emitRunEvent(run.id, "run.session", { type: "run.session", sessionId });
        },
        onEvent: async (event) => {
          if (event.type === "run.completed") return;
          this.emitRunEvent(run.id, event.type, event as unknown as Record<string, unknown>);
        },
      });
      const status = this.runOutcome(result.outcome);
      const summary = {
        kind: run.purpose,
        outcome: result.outcome,
        finalText: result.finalText,
        sessionId: result.sessionId ?? null,
        ...(packageContext.packageInfo ? { package: packageContext.packageInfo } : {}),
      };
      this.store.updateRun(run.id, {
        status,
        summary,
        error: result.error ?? null,
        endedAt: nowIso(),
        ...(result.sessionId ? { sessionId: result.sessionId } : {}),
      });
      emitCompleted(status, summary, result.error);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const status: RunRow["status"] = extras.controller.signal.aborted ? "cancelled" : "failed";
      this.emitRunEvent(run.id, "run.error", { type: "run.error", message });
      this.store.updateRun(run.id, { status, error: message, endedAt: nowIso() });
      emitCompleted(status, { kind: run.purpose }, message);
    }
  }

  cancelRun(id: string, actor = "local"): RunRow {
    const run = this.getRun(id);
    if (["succeeded", "failed", "cancelled", "needs-human"].includes(run.status)) return run;
    const controller = this.activeControllers.get(id);
    if (controller) controller.abort();
    else this.store.updateRun(id, { status: "cancelled", endedAt: nowIso() });
    this.store.recordAudit({ actor, action: "run.cancelled", targetType: "run", targetId: id });
    return this.getRun(id);
  }

  // --------------------------------------------------------- test suites

  createTestSuite(input: Record<string, unknown>, actor = "local"): TestSuiteRow {
    if (!isRecord(input)) throw badRequest("test suite body must be an object");
    const specRaw = input.spec !== undefined ? input.spec : input;
    const parsed = parseTestSpec(specRaw);
    if (!parsed.ok || !parsed.spec) throw new ServiceError(400, "invalid test spec", { code: "invalid_test_spec", details: parsed.problems });
    const spec = parsed.spec;
    const row = this.store.createTestSuite({
      name: spec.name,
      packageName: spec.package?.name ?? null,
      packageVersion: spec.package?.version ?? null,
      spec: spec as unknown as Record<string, unknown>,
    });
    this.store.recordAudit({ actor, action: "test_suite.created", targetType: "test_suite", targetId: row.id, detail: { name: spec.name, cases: spec.cases.length } });
    return row;
  }

  listTestSuites(): TestSuiteRow[] {
    return this.store.listTestSuites();
  }

  getTestSuite(id: string): TestSuiteRow {
    const row = this.store.getTestSuite(id);
    if (!row) throw new ServiceError(404, `test suite not found: ${id}`);
    return row;
  }

  listTestResults(runId: string): TestResultRow[] {
    this.getRun(runId);
    return this.store.listTestResults(runId);
  }

  // -------------------------------------------------------- fix proposals

  private buildFixPrompt(version: VersionRow, draft: ReturnType<ArtifactStore["loadDraft"]>, validation: BundleValidationReport): string {
    const parts: string[] = [];
    parts.push("You are fixing an AgentHUB / pi-web configuration bundle.");
    parts.push("Return ONLY a JSON object (no markdown fences) with shape:");
    parts.push('{"edits":[{"path":".pi/...","content":"<complete new file content>"}],"summary":"<short explanation>"}');
    parts.push("Rules: only use paths that already exist in the bundle or are inside .pi/; never add credentials, .env files, auth.json, ssh.json, or keys; keep changes minimal; preserve unrelated content; SKILL.md frontmatter needs name and description; .pi/mcp.json must be a JSON object with an mcpServers object; replacing `.pi/bundle.json` content must remain valid JSON bundle declaration.");
    parts.push(`Package: ${version.packageName}@${version.version}`);
    parts.push(`Validation issues: ${JSON.stringify(validation.issues, null, 2)}`);
    parts.push("Files:");
    parts.push(`--- .pi/bundle.json
${JSON.stringify(draft.package, null, 2)}`);
    let budget = 160_000;
    for (const file of draft.files) {
      const text = textOf(file.content);
      if (text.includes("\u0000") || text.length > budget) {
        parts.push(`--- ${file.path} (skipped: binary or too large, ${text.length} chars)`);
        continue;
      }
      parts.push(`--- ${file.path}\n${text}`);
      budget -= text.length;
    }
    return parts.join("\n");
  }

  private applyEditsToDraft(
    base: ReturnType<ArtifactStore["loadDraft"]>,
    edits: Array<{ path: string; content: string }>,
  ): ReturnType<ArtifactStore["loadDraft"]> {
    const files = base.files.map((file) => ({ ...file }));
    let packageDecl = { ...base.package } as Record<string, unknown>;
    const indexByPath = new Map(files.map((file, index) => [file.path, index]));
    for (const edit of edits) {
      const safe = normalizeBundlePath(edit.path);
      if (safe === ".pi/bundle.json") {
        let parsed: unknown;
        try {
          parsed = JSON.parse(edit.content);
        } catch {
          throw new ServiceError(422, `edit for .pi/bundle.json is not valid JSON`);
        }
        if (!isRecord(parsed)) throw new ServiceError(422, `.pi/bundle.json edit must be a JSON object`);
        packageDecl = parsed;
        continue;
      }
      const existingIndex = indexByPath.get(safe);
      if (existingIndex !== undefined) {
        files[existingIndex] = { path: safe, content: edit.content };
      } else {
        if (!safe.startsWith(".pi/") && safe !== "AGENTS.md" && safe !== "readme.md") {
          throw new ServiceError(422, `fix edit path is outside allowed bundle layout: ${safe}`);
        }
        indexByPath.set(safe, files.length);
        files.push({ path: safe, content: edit.content });
      }
    }
    return {
      format: "internal-bundle",
      package: packageDecl as unknown as ReturnType<ArtifactStore["loadDraft"]>["package"],
      files,
    };
  }

  private parseFixEdits(finalText: string): { edits: Array<{ path: string; content: string }>; summary?: string } {
    let parsed: unknown;
    try {
      parsed = extractJsonObject(finalText);
    } catch (error) {
      throw new ServiceError(422, `fix agent did not return valid JSON: ${error instanceof Error ? error.message : String(error)}`, {
        code: "invalid_fix_response",
      });
    }
    if (!isRecord(parsed) || !Array.isArray(parsed.edits)) {
      throw new ServiceError(422, "fix agent response must contain an edits array", { code: "invalid_fix_response" });
    }
    if (parsed.edits.length > 50) throw new ServiceError(422, "fix agent proposed more than 50 edits", { code: "invalid_fix_response" });
    const edits: Array<{ path: string; content: string }> = [];
    let totalBytes = 0;
    for (const rawEdit of parsed.edits) {
      if (!isRecord(rawEdit) || typeof rawEdit.path !== "string" || typeof rawEdit.content !== "string") {
        throw new ServiceError(422, "each edit must be { path: string, content: string }", { code: "invalid_fix_response" });
      }
      let safe: string;
      try {
        safe = normalizeBundlePath(rawEdit.path);
      } catch {
        throw new ServiceError(422, `fix edit has unsafe path: ${rawEdit.path}`, { code: "invalid_fix_response" });
      }
      totalBytes += Buffer.byteLength(rawEdit.content, "utf8");
      if (totalBytes > 2 * 1024 * 1024) throw new ServiceError(422, "fix edits exceed 2MB", { code: "invalid_fix_response" });
      edits.push({ path: safe, content: rawEdit.content });
    }
    return { edits, summary: typeof parsed.summary === "string" ? parsed.summary : undefined };
  }

  async createFixProposal(
    name: string,
    version: string,
    connectionId: string,
    actor = "local",
  ): Promise<Record<string, unknown>> {
    if (typeof connectionId !== "string" || !connectionId.trim()) throw badRequest("connectionId is required");
    const versionRow = this.requireVersion(name, version);
    const connection = this.createOrGetConnectionRow(connectionId.trim());
    if (!connection.enabled) throw new ServiceError(409, `connection is disabled: ${connection.id}`);
    if (!connection.purposes.some((purpose) => purpose === "fix" || purpose === "validate")) {
      throw new ServiceError(403, "connection is not enabled for fix/validate purpose", { code: "purpose_not_allowed" });
    }
    const draft = this.artifacts.loadDraft(versionRow.artifactRef);
    const baseDigest = draftDigest(draft);
    const baseValidation = validateBundleDraft(draft);
    const prompt = this.buildFixPrompt(versionRow, draft, baseValidation);
    const connector = this.connectorFor(connection);
    const timeoutMs = typeof connection.limits.timeoutMs === "number" ? connection.limits.timeoutMs : 300_000;
    const result = await connector.run({ prompt, timeoutMs, uiPolicy: "deny" });
    if (result.outcome !== "succeeded") {
      this.store.recordAudit({
        actor,
        action: "fix.failed",
        targetType: "package",
        targetId: `${name}@${version}`,
        outcome: "failure",
        detail: { connectionId: connection.id, error: result.error },
      });
      throw new ServiceError(502, `fix agent did not succeed: ${result.error ?? result.outcome}`, { code: "fix_agent_failed" });
    }
    const parsed = this.parseFixEdits(result.finalText);
    let proposedDraft: ReturnType<ArtifactStore["loadDraft"]>;
    try {
      proposedDraft = this.applyEditsToDraft(draft, parsed.edits);
    } catch (error) {
      if (error instanceof ServiceError) throw error;
      throw new ServiceError(422, error instanceof Error ? error.message : String(error), { code: "invalid_fix_response" });
    }
    const proposedValidation = validateBundleDraft(proposedDraft);
    const proposal = this.store.createFixProposal({
      packageName: versionRow.packageName,
      packageVersion: versionRow.version,
      connectionId: connection.id,
      baseDigest,
      edits: parsed.edits,
      summary: parsed.summary ?? null,
      baseReport: baseValidation as unknown as Record<string, unknown>,
      proposedReport: proposedValidation as unknown as Record<string, unknown>,
      status: "proposed",
      appliedVersion: null,
    });
    this.store.recordAudit({
      actor,
      action: "fix.proposed",
      targetType: "fix_proposal",
      targetId: proposal.id,
      detail: { package: `${name}@${version}`, connectionId: connection.id, edits: parsed.edits.length, proposedOk: proposedValidation.ok },
    });
    return this.fixProposalView(proposal);
  }

  listFixProposals(name: string, version: string): Array<Record<string, unknown>> {
    this.requireVersion(name, version);
    return this.store.listFixProposals(name, version).map((row) => this.fixProposalView(row));
  }

  getFixProposal(id: string): Record<string, unknown> {
    const row = this.store.getFixProposal(id);
    if (!row) throw new ServiceError(404, `fix proposal not found: ${id}`);
    return this.fixProposalView(row);
  }

  private fixProposalView(row: FixProposalRow): Record<string, unknown> {
    return {
      id: row.id,
      packageName: row.packageName,
      packageVersion: row.packageVersion,
      connectionId: row.connectionId,
      baseDigest: row.baseDigest,
      edits: row.edits,
      summary: row.summary,
      baseReport: row.baseReport,
      proposedReport: row.proposedReport,
      status: row.status,
      createdAt: row.createdAt,
      appliedVersion: row.appliedVersion,
    };
  }

  applyFixProposal(id: string, options: { version?: string; publish?: boolean; actor?: string } = {}): {
    proposal: Record<string, unknown>;
    version: VersionRow;
    validation: BundleValidationReport;
  } {
    const actor = options.actor ?? "local";
    const proposal = this.store.getFixProposal(id);
    if (!proposal) throw new ServiceError(404, `fix proposal not found: ${id}`);
    if (proposal.status !== "proposed") throw new ServiceError(409, `fix proposal is ${proposal.status}, not proposed`);
    const baseVersion = this.requireVersion(proposal.packageName, proposal.packageVersion);
    const baseDraft = this.artifacts.loadDraft(baseVersion.artifactRef);
    if (draftDigest(baseDraft) !== proposal.baseDigest) {
      throw new ServiceError(409, "base package content changed since the fix was proposed; re-run fix", { code: "base_digest_mismatch" });
    }
    const draft = this.applyEditsToDraft(baseDraft, proposal.edits);
    const validation = validateBundleDraft(draft);
    if (!validation.ok) {
      throw new ServiceError(422, "proposed fix still has validation errors; cannot apply", { code: "validation_failed", details: validation });
    }
    const nextVersion = options.version?.trim() || bumpPatch(baseVersion.version);
    if (!nextVersion) {
      throw new ServiceError(400, "base version is not SemVer; pass an explicit version", { code: "version_required" });
    }
    if (normalizeBundleName(String(draft.package.name)).name !== draft.package.name) {
      throw new ServiceError(422, "fix changed the bundle name to an invalid value");
    }
    const newPkg: Record<string, unknown> = { ...(draft.package as unknown as Record<string, unknown>), version: nextVersion };
    const newDraft = { ...draft, package: newPkg as unknown as typeof draft.package };
    const existing = this.store.getVersion(String(newPkg.name), nextVersion);
    const artifact = this.artifacts.writeDraft(newDraft as typeof draft);
    if (existing && existing.digest !== artifact.digest) {
      throw new ServiceError(409, `version ${String(newPkg.name)}@${nextVersion} already exists with a different digest`);
    }
    const now = nowIso();
    const status: VersionRow["status"] = options.publish ? "published" : "draft";
    this.store.upsertPackage(String(newPkg.name), String(newPkg.title), typeof newPkg.description === "string" ? newPkg.description : null);
    const version = this.store.saveVersion({
      ...(existing ? { id: existing.id } : {}),
      packageName: String(newPkg.name),
      version: nextVersion,
      channel: typeof newPkg.channel === "string" ? newPkg.channel : "stable",
      title: String(newPkg.title),
      description: typeof newPkg.description === "string" ? newPkg.description : null,
      manifest: newPkg,
      source: newPkg.source && typeof newPkg.source === "object" ? (newPkg.source as Record<string, unknown>) : null,
      digest: artifact.digest,
      artifactRef: artifact.digest,
      status,
      report: { schemaVersion: 1, generatedAt: now, source: { path: `fix:${id}` }, package: { name: String(newPkg.name), version: nextVersion, title: String(newPkg.title) }, findings: [], requiresReview: false, fixProposalId: id } as unknown as Record<string, unknown>,
      createdAt: now,
      publishedAt: status === "published" ? now : null,
    });
    const updatedProposal = this.store.updateFixProposal(id, { status: "applied", appliedVersion: nextVersion })!;
    this.store.recordAudit({
      actor,
      action: "fix.applied",
      targetType: "package",
      targetId: `${String(newPkg.name)}@${nextVersion}`,
      detail: { proposalId: id, base: `${baseVersion.packageName}@${baseVersion.version}`, status },
    });
    return { proposal: this.fixProposalView(updatedProposal), version, validation };
  }

  // ---------------------------------------------------------------- audit

  listAudit(limit = 100): AuditRow[] {
    return this.store.listAudit(limit);
  }
}

export { runTestSuite };
