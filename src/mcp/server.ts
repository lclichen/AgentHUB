import type { IncomingMessage, ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as z from "zod/v4";
import { ServiceError } from "../errors.ts";
import { HubService } from "../services/hub.ts";
import type { AuthUser } from "../auth/platform-auth.ts";
import { importZipBuffer } from "../importer/index.ts";
import { validateBundleDraft } from "../validators/bundle.ts";
import { isApkgBytes, readApkgHeader, sha256Hex } from "../apkg/apkg.ts";
import { fetchShareFile } from "./share-fetch.ts";

const MCP_BODY_LIMIT = 2 * 1024 * 1024;
const BASE64_EXPORT_LIMIT = 4 * 1024 * 1024;

function headerValue(req: IncomingMessage, name: string): string {
  const raw = req.headers[name.toLowerCase()];
  if (Array.isArray(raw)) return typeof raw[0] === "string" ? raw[0].trim() : "";
  return typeof raw === "string" ? raw.trim() : "";
}

async function readRequestBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) throw new ServiceError(413, "request body too large", { code: "payload_too_large" });
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function sendJson(res: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}): void {
  if (res.writableEnded) return;
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  res.end(text);
}

async function authenticateMcpRequest(
  req: IncomingMessage,
  url: URL,
  hub: HubService,
  apiToken: string,
): Promise<{ user: AuthUser } | { status: number; body: Record<string, unknown> }> {
  const authorization = req.headers.authorization ?? "";
  const bearer = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  const agentHubHeader = headerValue(req, "x-agenthub-token");
  const token = bearer || agentHubHeader;
  const platformKeyHeader = headerValue(req, "x-platform-api-key");
  const providerId =
    headerValue(req, "x-auth-provider") ||
    headerValue(req, "x-platform-provider") ||
    url.searchParams.get("provider") ||
    undefined;
  try {
    if (apiToken && token === apiToken) {
      return { user: hub.serviceAdminUser() };
    }
    if (token.startsWith("ahub_")) {
      const user = hub.authenticateAccessToken(token);
      if (user) return { user };
      return { status: 401, body: { error: "unauthorized", code: "invalid_token", message: "AgentHUB 访问令牌无效或已撤销" } };
    }
    if (token.startsWith("sk_")) {
      return { user: await hub.authenticatePlatformApiKey(token, providerId) };
    }
    if (platformKeyHeader) {
      return { user: await hub.authenticatePlatformApiKey(platformKeyHeader, providerId) };
    }
    // Local dev escape hatch only: HubService.authenticateSession(null) is non-null only with AGENTHUB_AUTH_DISABLED.
    const local = hub.authenticateSession(null);
    if (local) return { user: local };
    return {
      status: 401,
      body: {
        error: "unauthorized",
        code: "unauthorized",
        message:
          "MCP 请求需要身份凭证：Authorization: Bearer <AgentHUB 访问令牌 ahub_... 或平台 API Key sk_...>；多身份平台时用 X-Auth-Provider 指定 provider",
        providers: hub.authProviders.map((provider) => provider.id),
      },
    };
  } catch (error) {
    if (error instanceof ServiceError) {
      return {
        status: error.status === 429 ? 429 : 401,
        body: {
          error: "unauthorized",
          code: error.code ?? "unauthorized",
          message: error.message,
          ...(error.details !== undefined ? { details: error.details } : {}),
        },
      };
    }
    return { status: 401, body: { error: "unauthorized", code: "unauthorized", message: "身份校验失败" } };
  }
}

function ok(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function toolFailure(error: unknown): CallToolResult {
  if (error instanceof ServiceError) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({
            error: error.message,
            code: error.code ?? "error",
            status: error.status,
            ...(error.details !== undefined ? { details: error.details } : {}),
          }),
        },
      ],
    };
  }
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify({
          error: error instanceof Error ? error.message : String(error),
          code: "internal_error",
        }),
      },
    ],
  };
}

function skillsFromDraftFiles(files: Array<{ path: string }>): string[] {
  const names = new Set<string>();
  for (const file of files) {
    const parts = file.path.split("/");
    if (parts.length === 4 && parts[0] === ".pi" && parts[1] === "skills" && parts[3].toLowerCase() === "skill.md") {
      names.add(parts[2]);
    }
  }
  return [...names].sort();
}

const apkgOptionsSchema = z
  .object({
    harden: z.boolean().optional().describe("硬化扩展源码并加密/混淆 Python"),
    hardenPython: z.boolean().optional().describe("仅硬化 Python"),
    pythonBytecode: z.boolean().optional().describe("Python 编译为 CPython 3.11 字节码（与 compilePython 互斥）"),
    compilePython: z.boolean().optional().describe("Python 编译为原生扩展（与 pythonBytecode 互斥）"),
    stripPythonDocstrings: z.boolean().optional().describe("compilePython 时去掉 docstring"),
    watermarkMd: z.boolean().optional().describe("markdown 零宽水印（需要服务端配置客户标识）"),
    expiresAt: z.string().optional().describe("许可有效期 YYYY-MM-DD 或 ISO 时间"),
    maxImports: z.number().int().min(0).optional().describe("最大导入次数，0 表示不限"),
  })
  .partial();

export function createHubMcpServer(hub: HubService, user: AuthUser): McpServer {
  const server = new McpServer(
    { name: "agenthub", version: "0.2.0" },
    {
      instructions:
        "AgentHUB MCP：搜索、校验、预览并发布 Agent 配置包。上传文件必须先由 Agent 调用平台内置 share_file 工具生成 /api/share/<token> 链接，再把 shareUrl 传给 agenthub_validate_bundle / agenthub_preview_publish；不要粘贴 base64 或尝试读取服务端本地路径。发布前先 preview 并向用户确认；加密包发布后不提供明文导出。",
    },
  );

  const run = (handler: () => Promise<unknown> | unknown) => async (): Promise<CallToolResult> => {
    try {
      return ok(await handler());
    } catch (error) {
      return toolFailure(error);
    }
  };

  server.registerTool(
    "agenthub_whoami",
    {
      description: "查看当前 MCP 身份（AgentHUB 账号、身份平台 provider、角色）、加密打包能力和 share_file 来源配置状态。",
      inputSchema: {},
    },
    async () => {
      try {
        return ok({
          user: {
            id: user.id,
            username: user.username,
            email: user.email,
            role: user.role,
            providerId: user.providerId ?? null,
            providerUserId: user.providerUserId ?? null,
            providerRole: user.providerRole ?? null,
          },
          apkg: hub.getApkgCapabilities(),
          shareOriginsConfigured: hub.shareOrigins.length > 0,
          providers: hub.authProviders.map((provider) => provider.id),
        });
      } catch (error) {
        return toolFailure(error);
      }
    },
  );

  server.registerTool(
    "agenthub_search_packages",
    {
      description: "搜索/列出 AgentHUB 广场上公开的 Agents 包（支持关键字、分类、标签、排序与数量限制）。",
      inputSchema: {
        query: z.string().optional().describe("搜索关键字"),
        category: z.string().optional().describe("分类 id"),
        tag: z.string().optional().describe("标签"),
        sort: z.enum(["recommended", "new", "downloads", "likes"]).optional().describe("排序方式"),
        limit: z.number().int().min(1).max(100).optional().describe("返回条数上限，默认 20"),
      },
    },
    async (args) => {
      try {
        return ok(
          hub.searchPackages({
            q: args.query,
            category: args.category,
            tag: args.tag,
            sort: args.sort,
            limit: args.limit,
            status: "published",
          }),
        );
      } catch (error) {
        return toolFailure(error);
      }
    },
  );

  server.registerTool(
    "agenthub_list_categories",
    {
      description: "列出 Agents 包分类及数量。",
      inputSchema: {},
    },
    async () => {
      try {
        return ok(hub.getCategories());
      } catch (error) {
        return toolFailure(error);
      }
    },
  );

  server.registerTool(
    "agenthub_get_package",
    {
      description: "查看一个 Agents 包的元数据、版本列表、技能/提示词概要；指定 version 时返回该版本详情（加密 APKG 包只返回明文头元数据，不返回明文文件）。",
      inputSchema: {
        name: z.string().describe("包名"),
        version: z.string().optional().describe("版本号（可选）"),
      },
    },
    async (args) => {
      try {
        const { package: pkg, versions } = hub.getPackage(args.name, user);
        let selectedVersion: unknown = null;
        if (args.version) {
          selectedVersion = hub.getVersionDetail(args.name, args.version);
        } else {
          const published = versions.filter((row) => row.status === "published");
          const latest = published.length > 0 ? published[published.length - 1] : versions[versions.length - 1];
          if (latest) selectedVersion = hub.getVersionDetail(latest.packageName, latest.version);
        }
        return ok({
          package: pkg,
          versions: versions.map((row) => ({
            version: row.version,
            status: row.status,
            packageType: row.packageType,
            channel: row.channel,
            title: row.title,
            description: row.description,
            digest: row.digest,
            reviewed: row.reviewed,
            reviewedAt: row.reviewedAt,
            createdAt: row.createdAt,
            publishedAt: row.publishedAt,
          })),
          selectedVersion,
        });
      } catch (error) {
        return toolFailure(error);
      }
    },
  );

  server.registerTool(
    "agenthub_list_my_packages",
    {
      description: "列出当前身份发布/拥有的 Agents 包。",
      inputSchema: {},
    },
    async () => {
      try {
        return ok({ packages: hub.myPackages(user) });
      } catch (error) {
        return toolFailure(error);
      }
    },
  );

  server.registerTool(
    "agenthub_validate_bundle",
    {
      description:
        "读取 share_file 分享链接中的 zip 或 .apkg 并校验，不创建发布草稿。请先用内置 share_file 工具把包文件分享成 URL，再把 URL 作为 shareUrl 传入。",
      inputSchema: {
        shareUrl: z.string().describe("share_file 返回的 /api/share/<token> 链接"),
        filename: z.string().optional().describe("原始文件名（用于格式识别提示）"),
      },
    },
    async (args) => {
      try {
        const buffer = await fetchShareFile(args.shareUrl, { origins: hub.shareOrigins });
        if (isApkgBytes(buffer)) {
          const header = readApkgHeader(buffer);
          const fingerprint = sha256Hex(buffer);
          return ok({
            packageType: "apkg",
            encrypted: true,
            package: {
              name: header.name,
              title: header.title,
              description: header.description ?? "",
              version: header.version ?? "",
              channel: header.channel ?? "stable",
              buyer: header.buyer ?? null,
            },
            apkg: { header, fingerprint, recipient: header.recipient, license: header.license, bytes: buffer.length },
            validation: {
              ok: true,
              issues: [
                {
                  code: "apkg-opaque",
                  severity: "info",
                  message: "加密 APKG 包仅解析明文头；内容校验由 pi-web 导入时执行",
                },
              ],
            },
          });
        }
        const result = await importZipBuffer(buffer, { filename: args.filename });
        const validation = validateBundleDraft(result.draft);
        const pkg = result.draft.package;
        return ok({
          packageType: "plain",
          encrypted: false,
          package: {
            name: pkg.name,
            title: pkg.title,
            description: pkg.description ?? "",
            version: pkg.version,
            channel: pkg.channel ?? "stable",
            tags: pkg.tags ?? [],
            prompts: pkg.prompts ?? [],
            whenToUse: pkg.whenToUse ?? "",
            skills: skillsFromDraftFiles(result.draft.files),
          },
          validation,
          bytes: buffer.length,
        });
      } catch (error) {
        return toolFailure(error);
      }
    },
  );

  server.registerTool(
    "agenthub_preview_publish",
    {
      description:
        "通过 share_file 链接上传 zip 或 .apkg，生成发布预览（不正式发布）。普通明文包传 packageType=plain；需要 AgentHUB 服务端加密成 .apkg 时传 packageType=apkg 和 apkgOptions（或直接上传已加密的 .apkg，会自动识别为 apkg）。返回 importId、validation、draft、existingPackage、canPublish。",
      inputSchema: {
        shareUrl: z.string().describe("share_file 返回的 /api/share/<token> 链接"),
        filename: z.string().optional().describe("文件名（用于展示与格式识别）"),
        packageType: z.enum(["plain", "apkg"]).optional().describe("包类型：plain=普通明文 zip；apkg=加密 .apkg 包（上传明文 zip 时由服务端打包，上传 .apkg 时自动按 apkg 处理）"),
        apkgOptions: apkgOptionsSchema.optional().describe("packageType=apkg 且上传明文 zip 时的加密/硬化选项"),
      },
    },
    async (args) => {
      try {
        const buffer = await fetchShareFile(args.shareUrl, { origins: hub.shareOrigins });
        const preview = await hub.previewPublishZip(buffer, {
          filename: args.filename,
          user,
          ...(args.packageType ? { packageType: args.packageType } : {}),
          ...(args.apkgOptions ? { apkgOptions: args.apkgOptions } : {}),
        });
        return ok(preview);
      } catch (error) {
        return toolFailure(error);
      }
    },
  );

  server.registerTool(
    "agenthub_publish_package",
    {
      description:
        "正式发布 agenthub_preview_publish 生成的发布草稿（importId）。调用前必须先向用户展示预览并确认；可覆盖标题/简介/标签/分类/图标（以及明文/待加密包的版本号）。加密包发布后只提供 .apkg，不提供明文导出。",
      inputSchema: {
        importId: z.string().describe("preview 返回的 importId"),
        title: z.string().optional(),
        description: z.string().optional(),
        tags: z.union([z.array(z.string()), z.string()]).optional(),
        category: z.string().optional(),
        icon: z.string().optional(),
        version: z.string().optional().describe("版本号（加密上传的 .apkg 已写入包体，不能修改）"),
      },
    },
    async (args) => {
      try {
        const { importId, ...overrides } = args;
        const result = await hub.publishImport(importId, overrides, user);
        return ok(result);
      } catch (error) {
        return toolFailure(error);
      }
    },
  );

  server.registerTool(
    "agenthub_update_package_meta",
    {
      description: "更新当前用户拥有的 Agents 包展示信息（标题/简介/标签/分类/图标）。",
      inputSchema: {
        name: z.string().describe("包名"),
        title: z.string().optional(),
        description: z.string().optional(),
        tags: z.union([z.array(z.string()), z.string()]).optional(),
        category: z.string().optional(),
        icon: z.string().optional(),
      },
    },
    async (args) => {
      try {
        const { name, ...patch } = args;
        return ok(hub.updatePackageMetaForUser(name, patch, user));
      } catch (error) {
        return toolFailure(error);
      }
    },
  );

  server.registerTool(
    "agenthub_export_bundle",
    {
      description:
        "获取某个已发布版本的下载文件：普通包返回 .zip；APKG 包只返回加密的 .apkg（绝不返回明文）。小文件（≤4MB）会附带 base64，较大时使用返回的 downloadUrl（需带 Bearer 凭证）下载。",
      inputSchema: {
        name: z.string().describe("包名"),
        version: z.string().optional().describe("版本号（默认最新已发布版本）"),
      },
    },
    async (args) => {
      try {
        const { versions } = hub.getPackage(args.name, user);
        let version = args.version?.trim();
        if (!version) {
          const published = versions.filter((row) => row.status === "published");
          const latest = published.length > 0 ? published[published.length - 1] : versions[versions.length - 1];
          if (!latest) throw new ServiceError(404, `package has no versions: ${args.name}`);
          version = latest.version;
        }
        const row = hub.getVersionRow(args.name, version);
        const artifact = await hub.exportVersionZip(args.name, version, user.username);
        const payload: Record<string, unknown> = {
          packageType: row.packageType,
          encrypted: row.packageType === "apkg",
          filename: artifact.filename,
          bytes: artifact.buffer.length,
          sha256: sha256Hex(artifact.buffer),
          downloadUrl: `/api/v1/packages/${encodeURIComponent(args.name)}/versions/${encodeURIComponent(version)}/export`,
          note:
            row.packageType === "apkg"
              ? "APKG 包只提供加密的 .apkg 文件；不提供明文压缩包导出。"
              : "普通明文 zip 包。",
        };
        if (artifact.buffer.length <= BASE64_EXPORT_LIMIT) {
          payload.base64 = artifact.buffer.toString("base64");
        }
        return ok(payload);
      } catch (error) {
        return toolFailure(error);
      }
    },
  );

  void run;
  return server;
}

export async function handleMcpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  options: { hub: HubService; apiToken: string },
): Promise<void> {
  const method = (req.method ?? "GET").toUpperCase();
  if (method !== "POST") {
    res.writeHead(405, {
      Allow: "POST",
      ...(method === "GET" || method === "DELETE" ? { "Content-Type": "application/json; charset=utf-8" } : {}),
    });
    if (method === "GET" || method === "DELETE") {
      res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Method Not Allowed: use POST /mcp" }, id: null }));
    } else {
      res.end();
    }
    return;
  }
  const url = new URL(req.url ?? "/mcp", "http://localhost");
  const auth = await authenticateMcpRequest(req, url, options.hub, options.apiToken);
  if (!("user" in auth)) {
    res.setHeader("WWW-Authenticate", 'Bearer realm="agenthub"');
    sendJson(res, auth.status, {
      jsonrpc: "2.0",
      error: { code: -32001, message: typeof auth.body.message === "string" ? auth.body.message : "unauthorized", data: auth.body },
      id: null,
    });
    return;
  }
  let body: Buffer;
  try {
    body = await readRequestBody(req, MCP_BODY_LIMIT);
  } catch (error) {
    const message = error instanceof ServiceError ? error.message : "invalid request body";
    sendJson(res, error instanceof ServiceError ? error.status : 400, { jsonrpc: "2.0", error: { code: -32600, message }, id: null });
    return;
  }
  let parsedBody: unknown;
  try {
    parsedBody = body.length > 0 ? JSON.parse(body.toString("utf8")) : {};
  } catch {
    sendJson(res, 400, { jsonrpc: "2.0", error: { code: -32700, message: "Parse error: invalid JSON" }, id: null });
    return;
  }
  const server = createHubMcpServer(options.hub, auth.user);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.on("close", () => {
    void server.close().catch(() => {});
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, parsedBody);
  } catch (error) {
    if (!res.headersSent) {
      sendJson(res, 500, {
        jsonrpc: "2.0",
        error: { code: -32603, message: error instanceof Error ? error.message : "internal server error" },
        id: null,
      });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
}
