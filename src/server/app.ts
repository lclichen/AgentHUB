import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ServiceError } from "../errors.ts";
import { HubService, type HubServiceOptions } from "../services/hub.ts";
import type { ImportFormat } from "../importer/types.ts";
import type { RunEventRow } from "../storage/store.ts";
import type { AuthUser } from "../auth/platform-auth.ts";
import { handleMcpRequest } from "../mcp/server.ts";

export interface HubServerOptions extends HubServiceOptions {
  port?: number;
  host?: string;
  apiToken?: string;
  /** Seed the repository `seeds/` bundle catalog on startup (default true). */
  seedBuiltins?: boolean;
}

export interface RunningHubServer {
  server: ReturnType<typeof createServer>;
  hub: HubService;
  port: number;
  host: string;
  url: string;
  close: () => Promise<void>;
}

const DEFAULT_MAX_JSON = 2 * 1024 * 1024;
const DEFAULT_MAX_UPLOAD = 200 * 1024 * 1024;
const PUBLIC_DIR = fileURLToPath(new URL("../../public/", import.meta.url));
const SERVER_STARTED_AT = Date.now();
export const AGENTHUB_VERSION = "0.3.0";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function terminalRunStatus(status: string): boolean {
  return ["succeeded", "failed", "cancelled", "needs-human"].includes(status);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new ServiceError(400, "invalid URL encoding");
  }
}

async function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) {
      throw new ServiceError(413, `request body exceeds ${maxBytes} bytes`, { code: "payload_too_large" });
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage, maxBytes = DEFAULT_MAX_JSON): Promise<Record<string, unknown>> {
  const body = await readBody(req, maxBytes);
  if (body.length === 0) return {};
  const text = body.toString("utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ServiceError(400, "request body must be valid JSON");
  }
  if (!isRecord(parsed)) throw new ServiceError(400, "request body must be a JSON object");
  return parsed;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded) return;
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(text);
}

function sendJsonWithEtag(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  body: unknown,
  cacheControl = "private, no-cache",
): void {
  if (res.writableEnded) return;
  const text = JSON.stringify(body);
  const etag = `"${createHash("sha256").update(text).digest("hex").slice(0, 32)}"`;
  const raw = req.headers["if-none-match"];
  const candidates = typeof raw === "string" ? raw.split(",").map((value) => value.trim()) : [];
  const matches = candidates.some((candidate) => candidate === "*" || candidate === etag || candidate === `W/${etag}`);
  res.setHeader("ETag", etag);
  res.setHeader("Cache-Control", cacheControl);
  res.setHeader("Vary", "Authorization, Cookie");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (matches) {
    res.writeHead(304);
    res.end();
    return;
  }
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
  });
  res.end(text);
}

function sendZip(
  res: ServerResponse,
  status: number,
  payload: { filename: string; buffer: Buffer },
  extraHeaders: Record<string, string> = {},
): void {
  const isApkg = payload.filename.toLowerCase().endsWith(".apkg");
  res.writeHead(status, {
    "Content-Type": isApkg ? "application/octet-stream" : "application/zip",
    "Content-Length": payload.buffer.length,
    "Content-Disposition": `attachment; filename="${payload.filename.replace(/["\\]/g, "_")}"`,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  res.end(payload.buffer);
}

function sendStatic(req: IncomingMessage, res: ServerResponse, pathname: string): boolean {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const target = normalize(join(PUBLIC_DIR, ...relative.split("/")));
  if (!target.startsWith(normalize(PUBLIC_DIR + sep)) || !existsSync(target) || !statSync(target).isFile()) return false;
  const data = readFileSync(target);
  res.writeHead(200, {
    "Content-Type": MIME[extname(target).toLowerCase()] ?? "application/octet-stream",
    "Content-Length": data.length,
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(req.method === "HEAD" ? undefined : data);
  return true;
}

function actorFrom(req: IncomingMessage): string {
  const header = req.headers["x-agenthub-user"];
  if (typeof header === "string" && header.trim()) return header.trim().slice(0, 80);
  return "local";
}

const SESSION_COOKIE = "agenthub_sid";
const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function parseCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) {
      const value = part.slice(index + 1).trim();
      return value || null;
    }
  }
  return null;
}

function sessionCookieHeader(sid: string): string {
  const secure = ["1", "true", "yes", "on"].includes((process.env.AGENTHUB_COOKIE_SECURE ?? "").toLowerCase());
  return `${SESSION_COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MAX_AGE_SECONDS}${secure ? "; Secure" : ""}`;
}

function clearSessionCookieHeader(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function clientIp(req: IncomingMessage): string {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) return forwarded.split(",")[0].trim();
  return req.socket.remoteAddress ?? "unknown";
}

function allowLoginAttempt(key: string): boolean {
  const now = Date.now();
  if (loginAttempts.size > 5000) {
    for (const [entryKey, entry] of loginAttempts) if (entry.resetAt <= now) loginAttempts.delete(entryKey);
  }
  const current = loginAttempts.get(key);
  if (!current || current.resetAt <= now) {
    loginAttempts.set(key, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (current.count >= 10) return false;
  current.count += 1;
  return true;
}

function requireAdmin(hub: HubService, user: AuthUser | null): AuthUser {
  const actor = hub.requireUser(user);
  if (actor.role !== "admin") throw new ServiceError(403, "需要管理员权限", { code: "forbidden" });
  return actor;
}

type RouteHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  match: RegExpExecArray,
  actor: string,
  hub: HubService,
  user: AuthUser | null,
) => Promise<void> | void;

interface Route {
  method: string;
  regex: RegExp;
  handler: RouteHandler;
}

function buildRoutes(): Route[] {
  const routes: Route[] = [];
  const add = (method: string, regex: RegExp, handler: RouteHandler): void => {
    routes.push({ method, regex, handler });
  };

  add("GET", /^\/health$/, (_req, res) => {
    sendJson(res, 200, {
      status: "ok",
      name: "agenthub",
      version: AGENTHUB_VERSION,
      uptimeSeconds: Math.floor((Date.now() - SERVER_STARTED_AT) / 1000),
      time: new Date().toISOString(),
    });
  });

  // ---------------------------------------------------------------- auth
  add("GET", /^\/api\/v1\/auth\/config$/, async (_req, res, _m, _a, hub) => {
    sendJson(res, 200, await hub.getAuthConfig());
  });
  add("POST", /^\/api\/v1\/auth\/login$/, async (req, res, _m, _a, hub) => {
    const ip = clientIp(req);
    if (!allowLoginAttempt(`ip:${ip}`)) {
      throw new ServiceError(429, "登录尝试过于频繁，请稍后再试", { code: "rate_limited" });
    }
    const body = await readJson(req);
    const username = typeof body.username === "string" ? body.username.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";
    const query = new URL(req.url ?? "/", "http://localhost").searchParams;
    const providerHeader = typeof req.headers["x-auth-provider"] === "string" ? req.headers["x-auth-provider"] : undefined;
    const providerId =
      (typeof body.provider === "string" && body.provider.trim()) ||
      (providerHeader && providerHeader.trim()) ||
      query.get("provider") ||
      undefined;
    if (!username || !password) throw new ServiceError(400, "用户名和密码不能为空");
    if (!allowLoginAttempt(`user:${ip}:${providerId ?? "-"}:${username.toLowerCase()}`)) {
      throw new ServiceError(429, "登录尝试过于频繁，请稍后再试", { code: "rate_limited" });
    }
    const result = await hub.loginWithPlatform(username, password, providerId);
    res.setHeader("Set-Cookie", sessionCookieHeader(result.sid));
    sendJson(res, 200, { user: result.user, expiresAt: result.expiresAt });
  });
  add("POST", /^\/api\/v1\/auth\/exchange$/, async (req, res, _m, _a, hub) => {
    const query = new URL(req.url ?? "/", "http://localhost").searchParams;
    const body: Record<string, unknown> = await readJson(req).catch(() => ({}));
    let key = typeof req.headers["x-platform-api-key"] === "string" ? req.headers["x-platform-api-key"].trim() : "";
    if (!key) {
      const auth = req.headers.authorization ?? "";
      if (auth.startsWith("Bearer sk_")) key = auth.slice(7).trim();
    }
    if (!key && typeof body.apiKey === "string") key = body.apiKey.trim();
    const providerHeader = typeof req.headers["x-auth-provider"] === "string" ? req.headers["x-auth-provider"] : undefined;
    const providerId =
      (typeof body.provider === "string" && body.provider.trim()) ||
      (providerHeader && providerHeader.trim()) ||
      query.get("provider") ||
      undefined;
    if (!key) throw new ServiceError(400, "缺少平台 API Key");
    const result = await hub.exchangePlatformApiKey(key, providerId);
    res.setHeader("Set-Cookie", sessionCookieHeader(result.sid));
    sendJson(res, 200, { user: result.user, expiresAt: result.expiresAt });
  });
  add("GET", /^\/api\/v1\/auth\/me$/, (_req, res, _m, _a, _h, user) => {
    sendJson(res, 200, { authenticated: Boolean(user), user: user ?? null });
  });
  add("POST", /^\/api\/v1\/auth\/logout$/, (req, res, _m, _a, hub, user) => {
    const sid = parseCookie(req.headers.cookie, SESSION_COOKIE);
    hub.logoutSession(sid, user);
    res.setHeader("Set-Cookie", clearSessionCookieHeader());
    sendJson(res, 200, { ok: true });
  });
  add("GET", /^\/api\/v1\/auth\/identities$/, (_req, res, _m, _a, hub, user) => {
    sendJson(res, 200, { identities: hub.listUserIdentities(user) });
  });
  add("POST", /^\/api\/v1\/auth\/link$/, async (req, res, _m, _a, hub, user) => {
    const body = await readJson(req);
    sendJson(res, 200, await hub.linkPlatformIdentity(user, body));
  });
  add("POST", /^\/api\/v1\/auth\/unlink$/, async (req, res, _m, _a, hub, user) => {
    const body = await readJson(req);
    const providerId = typeof body.providerId === "string" ? body.providerId.trim() : "";
    if (!providerId) throw new ServiceError(400, "缺少 providerId");
    sendJson(res, 200, hub.unlinkUserIdentity(user, providerId));
  });
  add("GET", /^\/api\/v1\/auth\/tokens$/, (_req, res, _m, _a, hub, user) => {
    sendJson(res, 200, { tokens: hub.listAccessTokens(user) });
  });
  add("POST", /^\/api\/v1\/auth\/tokens$/, async (req, res, _m, _a, hub, user) => {
    const body = await readJson(req);
    sendJson(res, 201, hub.createAccessToken(user, body));
  });
  add("DELETE", /^\/api\/v1\/auth\/tokens\/([^/]+)$/, (_req, res, match, _a, hub, user) => {
    sendJson(res, 200, hub.revokeAccessToken(user, decodeSegment(match[1])));
  });

  add("GET", /^\/api\/v1\/capabilities$/, (_req, res, _m, _a, hub) => {
    sendJson(res, 200, { apkg: hub.getApkgCapabilities() });
  });

  // ------------------------------------------------------------- imports
  add("GET", /^\/api\/v1\/imports$/, (_req, res, _m, _a, hub, user) => {
    requireAdmin(hub, user);
    sendJson(res, 200, { imports: hub.listImports(100) });
  });
  add("POST", /^\/api\/v1\/imports$/, async (req, res, _m, actor, hub, user) => {
    requireAdmin(hub, user);
    const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
    if (contentType.includes("application/json")) {
      const body = await readJson(req, DEFAULT_MAX_JSON);
      if (typeof body.sourcePath !== "string" || !body.sourcePath.trim()) {
        throw new ServiceError(400, "sourcePath is required for directory imports; upload a zip with Content-Type: application/zip for uploads");
      }
      const format = typeof body.format === "string" ? (body.format as ImportFormat) : undefined;
      const staged = await hub.previewImportDirectory(body.sourcePath.trim(), { format, actor });
      sendJson(res, 201, staged);
      return;
    }
    const buffer = await readBody(req, DEFAULT_MAX_UPLOAD);
    if (buffer.length === 0) throw new ServiceError(400, "empty upload body");
    const query = new URL(req.url ?? "/", "http://localhost").searchParams;
    const filename = query.get("filename") ?? (typeof req.headers["x-filename"] === "string" ? req.headers["x-filename"] : undefined);
    const formatParam = query.get("format");
    const format = formatParam ? (formatParam as ImportFormat) : undefined;
    const staged = await hub.previewImportZip(buffer, { filename: filename ?? undefined, format, actor });
    sendJson(res, 201, staged);
  });
  add("GET", /^\/api\/v1\/imports\/([^/]+)$/, (_req, res, match, _a, hub, user) => {
    requireAdmin(hub, user);
    sendJson(res, 200, hub.describeImport(decodeSegment(match[1])));
  });
  add("POST", /^\/api\/v1\/imports\/([^/]+)\/apply$/, async (req, res, match, actor, hub, user) => {
    requireAdmin(hub, user);
    const body = await readJson(req);
    const result = hub.applyImport(decodeSegment(match[1]), {
      publish: body.publish === true,
      replace: body.replace === true,
      actor,
    });
    sendJson(res, 200, result);
  });
  add("POST", /^\/api\/v1\/imports\/([^/]+)\/discard$/, (_req, res, match, actor, hub, user) => {
    requireAdmin(hub, user);
    sendJson(res, 200, { import: hub.discardImport(decodeSegment(match[1]), actor) });
  });
  add("DELETE", /^\/api\/v1\/imports\/([^/]+)$/, (_req, res, match, actor, hub, user) => {
    requireAdmin(hub, user);
    sendJson(res, 200, { import: hub.discardImport(decodeSegment(match[1]), actor) });
  });

  // ------------------------------------------------------------ packages
  const searchHandler: RouteHandler = (req, res, _m, _a, hub) => {
    const query = new URL(req.url ?? "/", "http://localhost").searchParams;
    sendJson(
      res,
      200,
      hub.searchPackages({
        q: query.get("q") ?? undefined,
        tag: query.get("tag") ?? undefined,
        status: query.get("status") ?? undefined,
        category: query.get("category") ?? undefined,
        sort: query.get("sort") ?? undefined,
        reviewed: query.get("reviewed") ?? undefined,
        limit: Number(query.get("limit") ?? 20),
      }),
    );
  };
  add("GET", /^\/api\/v1\/categories$/, (_req, res, _m, _a, hub) => {
    sendJson(res, 200, hub.getCategories());
  });
  add("GET", /^\/api\/v1\/me\/packages$/, (_req, res, _m, _a, hub, user) => {
    sendJson(res, 200, { packages: hub.myPackages(user) });
  });
  add("GET", /^\/api\/v1\/me\/likes$/, (_req, res, _m, _a, hub, user) => {
    sendJson(res, 200, { packages: hub.myLikes(user) });
  });
  add("POST", /^\/api\/v1\/publish\/preview$/, async (req, res, _m, _a, hub, user) => {
    hub.requireUser(user);
    const buffer = await readBody(req, DEFAULT_MAX_UPLOAD);
    if (buffer.length === 0) throw new ServiceError(400, "上传内容为空");
    const query = new URL(req.url ?? "/", "http://localhost").searchParams;
    const filename = query.get("filename") ?? (typeof req.headers["x-filename"] === "string" ? req.headers["x-filename"] : undefined);
    const packageType = query.get("packageType") ?? undefined;
    let apkgOptions: Record<string, unknown> | undefined;
    const rawApkgOptions = query.get("apkgOptions");
    if (rawApkgOptions) {
      try {
        const parsed = JSON.parse(rawApkgOptions);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
        apkgOptions = parsed as Record<string, unknown>;
      } catch {
        throw new ServiceError(400, "apkgOptions 必须是 JSON 对象");
      }
    } else if (
      ["harden", "hardenPython", "pythonBytecode", "compilePython", "stripPythonDocstrings", "watermarkMd", "expiresAt", "maxImports"]
        .some((key) => query.has(key))
    ) {
      const boolParam = (key: string): boolean => ["1", "true", "yes", "on"].includes((query.get(key) ?? "").toLowerCase());
      apkgOptions = {
        harden: boolParam("harden"),
        hardenPython: boolParam("hardenPython"),
        pythonBytecode: boolParam("pythonBytecode"),
        compilePython: boolParam("compilePython"),
        stripPythonDocstrings: boolParam("stripPythonDocstrings"),
        watermarkMd: boolParam("watermarkMd"),
        ...(query.get("expiresAt") ? { expiresAt: query.get("expiresAt") } : {}),
        ...(query.get("maxImports") ? { maxImports: Number(query.get("maxImports")) } : {}),
      };
    }
    const result = await hub.previewPublishZip(buffer, {
      filename: filename ?? undefined,
      user,
      ...(packageType ? { packageType } : {}),
      ...(apkgOptions ? { apkgOptions } : {}),
    });
    sendJson(res, 201, result);
  });
  add("POST", /^\/api\/v1\/publish$/, async (req, res, _m, _a, hub, user) => {
    const body = await readJson(req);
    const importId = typeof body.importId === "string" ? body.importId.trim() : "";
    if (!importId) throw new ServiceError(400, "缺少 importId");
    const result = await hub.publishImport(importId, body, user);
    sendJson(res, 201, result);
  });
  add("GET", /^\/api\/v1\/search$/, searchHandler);
  add("GET", /^\/api\/v1\/packages\/search$/, searchHandler);
  add("GET", /^\/api\/v1\/packages$/, (req, res, _m, _a, hub) => {
    const query = new URL(req.url ?? "/", "http://localhost").searchParams;
    sendJson(res, 200, {
      packages: hub.listPackages({
        q: query.get("q") ?? undefined,
        tag: query.get("tag") ?? undefined,
        status: query.get("status") ?? undefined,
        category: query.get("category") ?? undefined,
        sort: query.get("sort") ?? undefined,
        reviewed: query.get("reviewed") ?? undefined,
      }),
    });
  });
  // Reviewed ("官方已审核") feed for WebUI direct install / update. Only the
  // latest published version counts, and the export is pinned to that digest.
  add("GET", /^\/api\/v1\/reviewed\/packages$/, (req, res, _m, _a, hub, user) => {
    const query = new URL(req.url ?? "/", "http://localhost").searchParams;
    sendJsonWithEtag(
      req,
      res,
      200,
      hub.getReviewedPackages({
        q: query.get("q") ?? undefined,
        tag: query.get("tag") ?? undefined,
        category: query.get("category") ?? undefined,
        sort: query.get("sort") ?? undefined,
        limit: Number(query.get("limit") ?? 50),
      }),
    );
  });
  add("GET", /^\/api\/v1\/reviewed\/packages\/([^/]+)\/export$/, async (_req, res, match, actor, hub) => {
    const artifact = await hub.exportReviewedPackage(decodeSegment(match[1]), actor);
    sendZip(res, 200, artifact, {
      "X-AgentHub-Version": artifact.version,
      "X-AgentHub-Digest": artifact.digest,
      "X-AgentHub-Export-Sha256": artifact.exportSha256,
      "X-AgentHub-Package-Type": artifact.packageType,
      "X-AgentHub-Reviewed-At": artifact.reviewedAt,
    });
  });
  add("GET", /^\/api\/v1\/reviewed\/packages\/([^/]+)$/, (req, res, match, _a, hub, user) => {
    sendJsonWithEtag(req, res, 200, hub.getReviewedPackage(decodeSegment(match[1]), user));
  });
  add("POST", /^\/api\/v1\/reviewed\/packages\/([^/]+)\/install$/, async (req, res, match, _a, hub, user) => {
    const body = await readJson(req);
    sendJson(
      res,
      200,
      hub.recordReviewedInstall(decodeSegment(match[1]), user, {
        source: body.source,
        fromVersion: body.fromVersion,
      }),
    );
  });
  add("POST", /^\/api\/v1\/packages\/([^/]+)\/versions\/([^/]+)\/review$/, async (req, res, match, _a, hub, user) => {
    requireAdmin(hub, user);
    const body = await readJson(req);
    sendJson(res, 200, hub.reviewVersion(decodeSegment(match[1]), decodeSegment(match[2]), body, user));
  });
  add("GET", /^\/api\/v1\/reviews$/, (req, res, _m, _a, hub, user) => {
    requireAdmin(hub, user);
    const query = new URL(req.url ?? "/", "http://localhost").searchParams;
    sendJson(res, 200, { reviews: hub.listReviews({ status: query.get("status") ?? undefined }) });
  });
  add("GET", /^\/api\/v1\/packages\/([^/]+)\/versions\/([^/]+)\/files\/(.+)$/, (req, res, match, _a, hub) => {
    const name = decodeSegment(match[1]);
    const version = decodeSegment(match[2]);
    const filePath = match[3].split("/").map(decodeSegment).join("/");
    sendJson(res, 200, hub.getVersionFile(name, version, filePath));
  });
  add("POST", /^\/api\/v1\/packages\/([^/]+)\/versions\/([^/]+)\/validate$/, (_req, res, match, actor, hub, user) => {
    const name = decodeSegment(match[1]);
    hub.assertCanManagePackage(name, user);
    sendJson(res, 200, hub.validateVersion(name, decodeSegment(match[2]), actor));
  });
  add("POST", /^\/api\/v1\/packages\/([^/]+)\/versions\/([^/]+)\/publish$/, (_req, res, match, actor, hub, user) => {
    const name = decodeSegment(match[1]);
    hub.assertCanManagePackage(name, user);
    sendJson(res, 200, { version: hub.publishVersion(name, decodeSegment(match[2]), actor) });
  });
  add("POST", /^\/api\/v1\/packages\/([^/]+)\/versions\/([^/]+)\/deprecate$/, (_req, res, match, actor, hub, user) => {
    const name = decodeSegment(match[1]);
    hub.assertCanManagePackage(name, user);
    sendJson(res, 200, { version: hub.deprecateVersion(name, decodeSegment(match[2]), actor) });
  });
  add("POST", /^\/api\/v1\/packages\/([^/]+)\/versions\/([^/]+)\/install$/, async (req, res, match, _a, hub, user) => {
    const body = await readJson(req);
    sendJson(
      res,
      200,
      hub.recordInstall(decodeSegment(match[1]), decodeSegment(match[2]), user, {
        source: body.source,
        fromVersion: body.fromVersion,
      }),
    );
  });
  add("PATCH", /^\/api\/v1\/packages\/([^/]+)\/meta$/, async (req, res, match, _a, hub, user) => {
    const body = await readJson(req);
    sendJson(res, 200, hub.updatePackageMetaForUser(decodeSegment(match[1]), body, user));
  });
  add("POST", /^\/api\/v1\/packages\/([^/]+)\/like$/, (_req, res, match, _a, hub, user) => {
    sendJson(res, 200, hub.toggleLike(decodeSegment(match[1]), user));
  });
  add("GET", /^\/api\/v1\/packages\/([^/]+)\/versions\/([^/]+)\/export$/, async (_req, res, match, actor, hub) => {
    sendZip(res, 200, await hub.exportVersionZip(decodeSegment(match[1]), decodeSegment(match[2]), actor));
  });
  add("GET", /^\/api\/v1\/packages\/([^/]+)\/versions\/([^/]+)\/fix-proposals$/, (_req, res, match, _a, hub, user) => {
    requireAdmin(hub, user);
    sendJson(res, 200, { proposals: hub.listFixProposals(decodeSegment(match[1]), decodeSegment(match[2])) });
  });
  add("POST", /^\/api\/v1\/packages\/([^/]+)\/versions\/([^/]+)\/fix-proposals$/, async (req, res, match, actor, hub, user) => {
    requireAdmin(hub, user);
    const body = await readJson(req);
    const proposal = await hub.createFixProposal(
      decodeSegment(match[1]),
      decodeSegment(match[2]),
      typeof body.connectionId === "string" ? body.connectionId : "",
      actor,
    );
    sendJson(res, 201, proposal);
  });
  add("GET", /^\/api\/v1\/packages\/([^/]+)\/versions\/([^/]+)$/, (_req, res, match, _a, hub) => {
    sendJson(res, 200, hub.getVersionDetail(decodeSegment(match[1]), decodeSegment(match[2])));
  });
  add("GET", /^\/api\/v1\/packages\/([^/]+)$/, (_req, res, match, _a, hub, user) => {
    sendJson(res, 200, hub.getPackage(decodeSegment(match[1]), user));
  });
  add("POST", /^\/api\/v1\/exports$/, async (req, res, _m, actor, hub, user) => {
    requireAdmin(hub, user);
    const body = await readJson(req);
    sendZip(res, 200, await hub.exportPackagesZip(Array.isArray(body.items) ? body.items : [], actor));
  });

  // --------------------------------------------------------- connections
  add("GET", /^\/api\/v1\/connections$/, (_req, res, _m, _a, hub, user) => {
    requireAdmin(hub, user);
    sendJson(res, 200, { connections: hub.listConnections() });
  });
  add("POST", /^\/api\/v1\/connections$/, async (req, res, _m, actor, hub, user) => {
    requireAdmin(hub, user);
    const body = await readJson(req);
    sendJson(res, 201, hub.createConnection(body, actor));
  });
  add("GET", /^\/api\/v1\/connections\/([^/]+)$/, (_req, res, match, _a, hub, user) => {
    requireAdmin(hub, user);
    sendJson(res, 200, hub.getConnection(decodeSegment(match[1])));
  });
  add("PATCH", /^\/api\/v1\/connections\/([^/]+)$/, async (req, res, match, actor, hub, user) => {
    requireAdmin(hub, user);
    const body = await readJson(req);
    sendJson(res, 200, hub.updateConnection(decodeSegment(match[1]), body, actor));
  });
  add("DELETE", /^\/api\/v1\/connections\/([^/]+)$/, (_req, res, match, actor, hub, user) => {
    requireAdmin(hub, user);
    hub.deleteConnection(decodeSegment(match[1]), actor);
    sendJson(res, 200, { ok: true });
  });
  add("POST", /^\/api\/v1\/connections\/([^/]+)\/test$/, async (_req, res, match, actor, hub, user) => {
    requireAdmin(hub, user);
    sendJson(res, 200, await hub.testConnection(decodeSegment(match[1]), actor));
  });

  // ---------------------------------------------------------------- runs
  add("GET", /^\/api\/v1\/runs$/, (_req, res, _m, _a, hub, user) => {
    requireAdmin(hub, user);
    sendJson(res, 200, { runs: hub.listRuns(100) });
  });
  add("POST", /^\/api\/v1\/runs$/, async (req, res, _m, actor, hub, user) => {
    requireAdmin(hub, user);
    const body = await readJson(req);
    const run = hub.createRun(body, actor);
    sendJson(res, 202, { run, eventsUrl: `/api/v1/runs/${run.id}/events` });
  });
  add("GET", /^\/api\/v1\/runs\/([^/]+)\/events$/, (req, res, match, _a, hub, user) => {
    requireAdmin(hub, user);
    const runId = decodeSegment(match[1]);
    hub.getRun(runId);
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "X-Content-Type-Options": "nosniff",
    });
    let closed = false;
    let lastSent = 0;
    let subscribed = false;
    const buffered: RunEventRow[] = [];
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let closeTimer: ReturnType<typeof setTimeout> | undefined;
    const writeEvent = (row: RunEventRow): void => {
      if (closed || res.writableEnded) return;
      if (row.seq <= lastSent) return;
      lastSent = row.seq;
      res.write(`id: ${row.seq}\ndata: ${JSON.stringify(row)}\n\n`);
    };
    const cleanup = (): void => {
      if (closed) return;
      closed = true;
      if (heartbeat) clearInterval(heartbeat);
      if (closeTimer) clearTimeout(closeTimer);
      unsubscribe();
    };
    const maybeClose = (): void => {
      if (closed || res.writableEnded) return;
      const current = hub.getRun(runId);
      if (!terminalRunStatus(current.status)) return;
      if (closeTimer) return;
      closeTimer = setTimeout(() => {
        if (!closed && !res.writableEnded) res.end();
        cleanup();
      }, 50);
      closeTimer.unref?.();
    };
    const unsubscribe = hub.subscribeRun(runId, (row) => {
      if (!subscribed) {
        buffered.push(row);
        return;
      }
      writeEvent(row);
      maybeClose();
    });
    const existing = hub.listRunEvents(runId);
    for (const row of existing) writeEvent(row);
    buffered.sort((a, b) => a.seq - b.seq);
    for (const row of buffered) writeEvent(row);
    buffered.length = 0;
    subscribed = true;
    if (closed || res.writableEnded) return;
    heartbeat = setInterval(() => {
      if (!closed && !res.writableEnded) res.write(": ping\n\n");
    }, 15_000);
    heartbeat.unref?.();
    req.on("close", cleanup);
    res.on("close", cleanup);
    maybeClose();
  });
  add("GET", /^\/api\/v1\/runs\/([^/]+)\/results$/, (_req, res, match, _a, hub, user) => {
    requireAdmin(hub, user);
    sendJson(res, 200, { results: hub.listTestResults(decodeSegment(match[1])) });
  });
  add("GET", /^\/api\/v1\/runs\/([^/]+)$/, (_req, res, match, _a, hub, user) => {
    requireAdmin(hub, user);
    sendJson(res, 200, { run: hub.getRun(decodeSegment(match[1])) });
  });
  add("POST", /^\/api\/v1\/runs\/([^/]+)\/cancel$/, (_req, res, match, actor, hub, user) => {
    requireAdmin(hub, user);
    sendJson(res, 200, { run: hub.cancelRun(decodeSegment(match[1]), actor) });
  });

  // ---------------------------------------------------------- test suites
  add("GET", /^\/api\/v1\/test-suites$/, (_req, res, _m, _a, hub, user) => {
    requireAdmin(hub, user);
    sendJson(res, 200, { testSuites: hub.listTestSuites() });
  });
  add("POST", /^\/api\/v1\/test-suites$/, async (req, res, _m, actor, hub, user) => {
    requireAdmin(hub, user);
    const body = await readJson(req);
    sendJson(res, 201, hub.createTestSuite(body, actor));
  });
  add("GET", /^\/api\/v1\/test-suites\/([^/]+)$/, (_req, res, match, _a, hub, user) => {
    requireAdmin(hub, user);
    sendJson(res, 200, hub.getTestSuite(decodeSegment(match[1])));
  });
  add("POST", /^\/api\/v1\/test-suites\/([^/]+)\/runs$/, async (req, res, match, actor, hub, user) => {
    requireAdmin(hub, user);
    const body = await readJson(req);
    const run = hub.createRun(
      {
        ...body,
        purpose: "runtime-test",
        testSuiteId: decodeSegment(match[1]),
      },
      actor,
    );
    sendJson(res, 202, { run, eventsUrl: `/api/v1/runs/${run.id}/events` });
  });

  // -------------------------------------------------------- fix proposals
  add("GET", /^\/api\/v1\/fix-proposals\/([^/]+)$/, (_req, res, match, _a, hub, user) => {
    requireAdmin(hub, user);
    sendJson(res, 200, hub.getFixProposal(decodeSegment(match[1])));
  });
  add("POST", /^\/api\/v1\/fix-proposals\/([^/]+)\/apply$/, async (req, res, match, actor, hub, user) => {
    requireAdmin(hub, user);
    const body = await readJson(req);
    sendJson(
      res,
      200,
      hub.applyFixProposal(decodeSegment(match[1]), {
        version: typeof body.version === "string" ? body.version : undefined,
        publish: body.publish === true,
        actor,
      }),
    );
  });

  // --------------------------------------------------------------- audit
  add("GET", /^\/api\/v1\/audit$/, (req, res, _m, _a, hub, user) => {
    requireAdmin(hub, user);
    const query = new URL(req.url ?? "/", "http://localhost").searchParams;
    const limit = Math.min(500, Math.max(1, Number(query.get("limit") ?? 100) || 100));
    sendJson(res, 200, { events: hub.listAudit(limit) });
  });
  add("GET", /^\/api\/v1\/admin\/status$/, (_req, res, _m, _a, hub, user) => {
    requireAdmin(hub, user);
    sendJson(
      res,
      200,
      hub.getAdminStatus({
        version: AGENTHUB_VERSION,
        uptimeSeconds: Math.floor((Date.now() - SERVER_STARTED_AT) / 1000),
      }),
    );
  });

  return routes;
}

const ROUTES = buildRoutes();

export async function startServer(options: HubServerOptions): Promise<RunningHubServer> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 8791;
  const envImportRoots = (process.env.AGENTHUB_IMPORT_ROOTS ?? "")
    .split(",")
    .map((root) => root.trim())
    .filter(Boolean);
  const hub = new HubService({
    ...options,
    ...(options.allowedImportRoots ? {} : { allowedImportRoots: envImportRoots }),
  });
  if (options.seedBuiltins !== false) {
    const seeded = hub.seedBuiltins();
    if (seeded.loaded.length > 0) {
      console.log(`[agenthub] seeded ${seeded.loaded.length} built-in bundle(s)`);
    }
    for (const failed of seeded.failed) {
      console.warn(`[agenthub] built-in seed failed (${failed.dir}): ${failed.error}`);
    }
  }
  const apiToken = options.apiToken ?? process.env.AGENTHUB_API_TOKEN ?? "";

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const pathname = url.pathname;
      if (pathname === "/mcp" || pathname.startsWith("/mcp/")) {
        await handleMcpRequest(req, res, { hub, apiToken });
        return;
      }
      if (!pathname.startsWith("/api/") && (req.method === "GET" || req.method === "HEAD")) {
        if (sendStatic(req, res, pathname)) return;
      }
      const cookieSid = parseCookie(req.headers.cookie, SESSION_COOKIE);
      const authHeader = req.headers.authorization ?? "";
      const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      const serviceAdmin = Boolean(apiToken) && bearerToken === apiToken;
      const bearerUser = !serviceAdmin && bearerToken ? hub.authenticateAccessToken(bearerToken) : null;
      const user: AuthUser | null = serviceAdmin
        ? hub.serviceAdminUser()
        : bearerUser ?? hub.authenticateSession(cookieSid);
      const isAuthEndpoint = pathname.startsWith("/api/v1/auth/");
      const isPublicEndpoint = pathname === "/api/v1/capabilities";
      if (pathname !== "/health" && pathname.startsWith("/api/") && apiToken && !isAuthEndpoint && !isPublicEndpoint) {
        if (!serviceAdmin && !user) {
          sendJson(res, 401, { error: "unauthorized", code: "unauthorized" });
          return;
        }
      }
      const method = (req.method ?? "GET").toUpperCase();
      for (const route of ROUTES) {
        if (route.method !== method) continue;
        const match = route.regex.exec(pathname);
        if (!match) continue;
        await route.handler(req, res, match, user?.username ?? actorFrom(req), hub, user);
        return;
      }
      if (!pathname.startsWith("/api/") && (req.method === "GET" || req.method === "HEAD")) {
        if (sendStatic(req, res, "/")) return;
      }
      if (pathname.startsWith("/api/")) {
        sendJson(res, 404, { error: "not found", code: "not_found" });
        return;
      }
      sendJson(res, 404, { error: "not found", code: "not_found" });
    } catch (error) {
      if (res.writableEnded) return;
      if (error instanceof ServiceError) {
        sendJson(res, error.status, {
          error: error.message,
          ...(error.code ? { code: error.code } : {}),
          ...(error.details !== undefined ? { details: error.details } : {}),
        });
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      console.error("[agenthub] request failed:", message);
      sendJson(res, 500, { error: "internal server error", detail: message });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;

  return {
    server,
    hub,
    port: actualPort,
    host,
    url: `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${actualPort}`,
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
      hub.close();
    },
  };
}

export const __routesForTest = { ROUTES };
void isRecord;
