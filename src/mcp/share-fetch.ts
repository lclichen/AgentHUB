import { ServiceError } from "../errors.ts";

export const DEFAULT_SHARE_MAX_BYTES = 200 * 1024 * 1024;
const SHARE_PATH_PATTERN = /^\/api\/share\/[A-Za-z0-9_-]{16,64}$/;

function normalizeOrigin(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/** Parse AGENTHUB_SHARE_ORIGINS / options.shareOrigins into normalized origins. */
export function resolveShareOrigins(input?: string[]): string[] {
  const raw =
    input ??
    (process.env.AGENTHUB_SHARE_ORIGINS ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
  const origins = new Set<string>();
  for (const entry of raw) {
    const origin = normalizeOrigin(entry);
    if (origin) origins.add(origin);
  }
  return [...origins];
}

export interface ShareFetchOptions {
  origins: string[];
  maxBytes?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Fetch a pi-web `share_file` snapshot URL. Security properties:
 *  - only `<allowed origin>/api/share/<token>` (validated path shape)
 *  - http/https, no credentials, no query/fragment
 *  - never follows redirects (SSRF / token exfiltration guard)
 *  - bounded size + timeout; errors never include the URL/token
 */
export async function fetchShareFile(shareUrl: string, options: ShareFetchOptions): Promise<Buffer> {
  if (typeof shareUrl !== "string" || !shareUrl.trim()) {
    throw new ServiceError(400, "缺少 shareUrl（请先调用 share_file 获取文件分享链接）", { code: "share_url_required" });
  }
  let parsed: URL;
  try {
    parsed = new URL(shareUrl.trim());
  } catch {
    throw new ServiceError(400, "shareUrl 不是合法 URL", { code: "share_url_invalid" });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ServiceError(400, "shareUrl 只支持 http/https", { code: "share_url_invalid" });
  }
  if (parsed.username || parsed.password) {
    throw new ServiceError(400, "shareUrl 不能包含凭据", { code: "share_url_invalid" });
  }
  if (parsed.search || parsed.hash) {
    throw new ServiceError(400, "shareUrl 不能包含查询参数或片段", { code: "share_url_invalid" });
  }
  if (!SHARE_PATH_PATTERN.test(parsed.pathname)) {
    throw new ServiceError(400, "shareUrl 必须是 /api/share/<token> 分享文件链接", { code: "share_url_invalid" });
  }
  if (options.origins.length === 0) {
    throw new ServiceError(503, "AgentHUB 尚未配置允许的 share_file 来源（AGENTHUB_SHARE_ORIGINS）", {
      code: "share_origin_not_configured",
    });
  }
  if (!options.origins.includes(parsed.origin)) {
    throw new ServiceError(403, "该 shareUrl 的来源不在允许的 WebUI 列表中", { code: "share_origin_not_allowed" });
  }
  const maxBytes = options.maxBytes ?? DEFAULT_SHARE_MAX_BYTES;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(parsed.toString(), {
      method: "GET",
      redirect: "manual",
      headers: { Accept: "application/octet-stream, application/zip, */*" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : "Error";
    throw new ServiceError(502, `无法获取 share_file 文件（${name === "TimeoutError" ? "请求超时" : "网络不可达"}）`, {
      code: "share_fetch_failed",
    });
  }
  if (response.status >= 300 && response.status < 400) {
    throw new ServiceError(502, "share_file 链接返回了重定向，已拒绝跟随", { code: "share_fetch_redirect" });
  }
  if (response.status === 404) {
    throw new ServiceError(404, "share_file 链接不存在或已失效", { code: "share_not_found" });
  }
  if (response.status === 410) {
    throw new ServiceError(410, "share_file 链接已过期或下载次数已用尽", { code: "share_expired" });
  }
  if (!response.ok) {
    throw new ServiceError(502, `获取 share_file 文件失败（HTTP ${response.status}）`, { code: "share_fetch_failed" });
  }
  const lengthHeader = response.headers.get("content-length");
  if (lengthHeader) {
    const length = Number(lengthHeader);
    if (Number.isFinite(length) && length > maxBytes) {
      throw new ServiceError(413, `文件超过大小上限（${maxBytes} 字节）`, { code: "payload_too_large" });
    }
  }
  let data: Buffer;
  try {
    const arrayBuffer = await response.arrayBuffer();
    data = Buffer.from(arrayBuffer);
  } catch {
    throw new ServiceError(502, "读取 share_file 内容失败", { code: "share_fetch_failed" });
  }
  if (data.length === 0) throw new ServiceError(400, "share_file 内容为空", { code: "share_empty" });
  if (data.length > maxBytes) {
    throw new ServiceError(413, `文件超过大小上限（${maxBytes} 字节）`, { code: "payload_too_large" });
  }
  return data;
}
