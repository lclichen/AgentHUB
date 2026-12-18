# WebUI 接入 AgentHUB 服务说明

> 面向：pi-web WebUI（当前测试 VM `127.0.0.1:30141` → rocky）或其它平台 WebUI。
> 状态：**搜索 API 与内置种子包已实现（2026-12-17）**；pi-web 侧的 BFF 代理/UI 尚未改代码，本文给出可直接照做的对接方式、接口样例与建议步骤。

## 1. 推荐拓扑（不要让浏览器直连 AgentHUB）

```text
浏览器 ──(会话 Cookie)──▶ pi-web BFF / WebUI (30141)
                             │  server-to-server，带 AGENTHUB_API_TOKEN
                             ▼
                        AgentHUB 服务 (默认 8791)
                         ├─ /api/v1/search            搜索 Agent 配置包
                         ├─ /api/v1/packages/...      详情/版本/文件/校验/导出 zip
                         └─ /api/v1/connections/...   连接与运行测试（管理面）
```

- 浏览器只访问 pi-web 自己的路由；`AGENTHUB_API_TOKEN`、连接 API Key、主密钥只留在服务端。
- AgentHUB 默认没有 CORS 头、默认绑定 `127.0.0.1`；设计为**内部服务**，由 pi-web BFF 调用，而不是浏览器跨域直连。
- **网络可达性**：
  - 同机/同 VM（推荐）：AgentHUB 与 pi-web 都部署在 rocky（如 `127.0.0.1:8791`）。
  - 本地 AgentHUB + 远端 pi-web：可从本机建立 SSH 反向端口转发，让 rocky 的 `127.0.0.1:8791` 指向本机 AgentHUB：
    ```bash
    ssh -N -R 8791:127.0.0.1:8791 root@rocky
    ```
    （仅在隧道保持期间有效；生产请直接把 AgentHUB 部署到同机/内网。）
  - 不要直接把 8791 暴露到公网；如必须跨机，配反向代理 TLS + 强随机 `AGENTHUB_API_TOKEN` + 网络 ACL。

## 2. 启动 AgentHUB（自动带内置 Agent 种子包）

```bash
cd agenthub
AGENTHUB_MASTER_KEY="$(openssl rand -hex 24)" \
AGENTHUB_API_TOKEN="$(openssl rand -hex 24)" \
npm run serve
# 默认 http://127.0.0.1:8791 ，数据在 ./data（或 AGENTHUB_DATA_DIR）
```

启动时会自动调用 `seedBuiltins()` 把仓库 `seeds/` 下的内置配置包导入目录并标记 `published`（幂等：已存在的 `name@version` 不覆盖）。当前内置 7 个：

| name | 标题 | 用途（搜索关键词示例） | 来源/许可 |
|---|---|---|---|
| `office-presentations` | 演示文稿设计（PPT） | PPT/pptx/幻灯片/演示文稿/汇报/路演/做PPT | ZCode `presentations@0.2.10` — Apache-2.0 |
| `office-spreadsheets` | 电子表格分析（Excel） | Excel/xlsx/csv/表格/数据分析/报表/财务 | ZCode `spreadsheets@0.2.10` — Apache-2.0 |
| `office-documents` | Word 文档写作（DOCX） | Word/docx/文档/报告/合同/简历/公文 | ZCode `documents@0.2.10` — Apache-2.0 |
| `pdf-toolkit` | PDF 制作与处理 | PDF/转换/报告/简历/海报/合并/拆分/表单 | ZCode `pdf@0.2.11` — Apache-2.0 |
| `skill-creator` | 技能设计助手 | 技能/SKILL.md/提示词/工作流 | ZCode `skill-creator@0.1.0` — MIT |
| `web-ui-tester` | Web 界面测试助手 | Web/UI/浏览器/前端/测试/验收 | ZCode `browser-use@0.5.3` — MIT |
| `bundle-reviewer` | Agent 配置包检查与修复 | 配置包/检查/修复/校验/bundle/MCP | AgentHUB 自建示例 |

来源与完整许可说明见 `seeds/SOURCES.md` 及每个 bundle 的 `readme.md` / `LICENSE.txt` / `SOURCE.md`。

## 3. 搜索 API（Agent search）

### 3.1 请求

```http
GET /api/v1/search?q=<关键词>&limit=20&status=published&tag=<可选标签>
Authorization: Bearer <AGENTHUB_API_TOKEN>   # 未配置 token 时不需要
```

- 别名：`GET /api/v1/packages/search?...`（同一响应）。
- `q`：自由文本，支持中文/英文；匹配 `name`、`title`、`tags`、`skills`、`whenToUse`、`description`、`prompts`、来源名，按权重排序（名称 > 标题 > 标签/技能 > 适用场景 > 描述 > 推荐提示）。token 以空格分词；中文无空格短语允许 bigram 兜底。
- `limit`：1–100，默认 20。
- `status`：如 `published`（种子包均为 published）；`tag`：精确标签过滤。

示例：

```bash
curl -sS -H "Authorization: Bearer $AGENTHUB_API_TOKEN" \
  "http://127.0.0.1:8791/api/v1/search?q=PPT&limit=5" | jq
```

响应（节选）：

```json
{
  "query": "PPT",
  "total": 2,
  "limit": 5,
  "items": [
    {
      "name": "office-presentations",
      "title": "演示文稿设计（PPT）",
      "description": "制作、编辑、排版、审阅和导出 PPT / 演示文稿……",
      "tags": ["deck", "office", "ppt", "pptx", "slides", "演示文稿", "幻灯片", "汇报"],
      "whenToUse": "当你需要制作或修改 PPT / 演示文稿 / 幻灯片……",
      "prompts": ["帮我根据这份大纲制作一份专业的 PPT（幻灯片）", "..."],
      "skills": ["pptx"],
      "source": { "format": "zcode-plugin", "originalName": "presentations/pptx", "originalVersion": "0.2.10", "uri": "zcode-plugins-official/presentations@0.2.10" },
      "latestVersion": "1.0.0",
      "latestStatus": "published",
      "versionCount": 1,
      "score": 80,
      "versions": [{ "version": "1.0.0", "status": "published", "digest": "…" }]
    }
  ]
}
```

预期搜索示例（当前种子）：

- `q=PPT` / `q=幻灯片` / `q=做PPT` → `office-presentations` 排第一
- `q=Excel` → `office-spreadsheets`
- `q=PDF` → `pdf-toolkit`
- `q=Web 测试` → `web-ui-tester`
- `q=配置包检查` → `bundle-reviewer`

### 3.2 详情 / 文件 / 导出

```http
GET /api/v1/packages/:name
      → { package: {name,title,description,...}, versions: [...] }

GET /api/v1/packages/:name/versions/:version
      → { version: {...manifest,source,digest,status}, files: [".pi/skills/pptx/SKILL.md", ...], validation: {ok,issues,summary} }

GET /api/v1/packages/:name/versions/:version/files/<relative/path>
      → { path, size, content? , base64? }   # 文本直接给 content，≤2MB 可预览

POST /api/v1/packages/:name/versions/:version/validate
      → 确定性校验报告

GET /api/v1/packages/:name/versions/:version/export
      → application/zip（.pi/bundle.json + .pi/**）
```

`export` 得到的 zip 可以直接作为 pi-web 的模板库上传包（通过已有 `POST /api/bundles` / Agents 管理），或交给管理员审核后导入。

## 4. pi-web 侧接入步骤（参考实现）

> pi-web 代码目前不在本仓库内；以下为推荐的最小接入方式（需要用户确认后在 `pi-web-110` 分支实现）。核心原则：**pi-web BFF 代理 + 服务端 token + 用户/admin 鉴权不变**。

### 4.1 配置

pi-web 服务端环境变量（例如 `.env.local` 或部署配置）：

```bash
AGENTHUB_URL=http://127.0.0.1:8791
AGENTHUB_API_TOKEN=<与 AgentHUB 启动时相同的 token>
```

### 4.2 服务端客户端（`lib/agenthub-client.ts` 示例）

```ts
export interface AgentHubSearchItem {
  name: string;
  title: string;
  description: string | null;
  tags: string[];
  whenToUse: string | null;
  prompts: string[];
  skills: string[];
  latestVersion: string | null;
  latestStatus: string | null;
  versionCount: number;
  score?: number;
}

function agentHubConfig(): { baseUrl: string; token: string } {
  const baseUrl = process.env.AGENTHUB_URL?.replace(/\/+$/, "");
  if (!baseUrl) throw new Error("AGENTHUB_URL is not configured");
  return { baseUrl, token: process.env.AGENTHUB_API_TOKEN ?? "" };
}

async function agentHubFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const { baseUrl, token } = agentHubConfig();
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const res = await fetch(`${baseUrl}${path}`, { ...init, headers, cache: "no-store" });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`AgentHUB ${res.status}: ${text.slice(0, 300)}`);
  }
  return res;
}

export async function searchAgentHub(q: string, limit = 20): Promise<AgentHubSearchItem[]> {
  const url = `/api/v1/search?q=${encodeURIComponent(q)}&limit=${limit}&status=published`;
  const res = await agentHubFetch(url);
  const payload = (await res.json()) as { items?: AgentHubSearchItem[] };
  return payload.items ?? [];
}

export async function downloadAgentHubBundle(name: string, version: string): Promise<Response> {
  return agentHubFetch(
    `/api/v1/packages/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}/export`,
  );
}
```

### 4.3 BFF 路由示例（Next.js App Router）

```ts
// app/api/agenthub/search/route.ts
import { NextResponse } from "next/server";
import { requireUserIdentity } from "@/lib/web-session";
import { searchAgentHub } from "@/lib/agenthub-client";

export async function GET(req: Request) {
  const identity = requireUserIdentity(req);
  if (!identity.ok) return NextResponse.json({ error: "登录已失效" }, { status: 401 });
  const q = new URL(req.url).searchParams.get("q")?.trim() ?? "";
  if (!q) return NextResponse.json({ items: [] });
  try {
    return NextResponse.json({ items: await searchAgentHub(q.slice(0, 100)) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 502 });
  }
}
```

下载/导入（管理员）：

```ts
// app/api/agenthub/packages/[name]/versions/[version]/import/route.ts（示意）
// 1) requireAdminIdentity(req)
// 2) downloadAgentHubBundle(name, version) 取 zip 到内存（上限检查）
// 3) 复用 pi-web 现有模板库导入逻辑（或服务端内部调用 POST /api/bundles 的同等校验/落库路径）
// 4) 返回 { ok, name, version, replaced }，并写审计（入参用户 + agentHub 包名/版本/digest）
```

> 注意：按 pi-web 的安全边界，**不要**让浏览器直接下载 AgentHUB 带 token 的 URL；下载和导入都走 BFF，且导入仍必须经过 pi-web 自己的 bundle 导入闸门（路径/凭据/MCP/信任校验）。

### 4.4 建议的 WebUI 交互

1. **设置 → Agents 管理**：增加“从 AgentHUB 搜索 Agent”输入框；调用 pi-web BFF `/api/agenthub/search`，显示标题、`name@version`、描述、标签、适用场景、推荐提示、来源/许可；点击查看详情/文件。
2. **安装按钮**（管理员）：走 BFF 下载导出 zip → pi-web 模板库上传（复用现有 `POST /api/bundles` 逻辑），完成后出现在 pi-web 原生 Agents 管理列表；用户可按原有流程套用到项目/新建项目。
3. **新会话/项目向导**：可选地在“选择智能体”步骤增加 AgentHUB 搜索入口，但第一期先做管理页搜索即可。
4. **Agent 工具（可选，后续）**：给 pi-web 增加 `agenthub_search_agents` / `agenthub_inspect_bundle` 工具（BFF 转发），让会话内 Agent 在用户确认后按需发现并提议安装——需遵守 pi-web 的信任/确认机制。
5. **独立演示**：直接打开 AgentHUB 自带工作台 `http://127.0.0.1:8791`，在“配置包目录”搜索 `PPT` / `Excel` / `PDF` / `Web 测试` / `配置包检查`，查看内置种子包的文件、校验与导出 zip。

## 5. 安全与运维注意

- AgentHUB 的 `AGENTHUB_API_TOKEN` 只配在 pi-web 服务端；不要打进前端 bundle/`NEXT_PUBLIC_*`。
- AgentHUB 连接配置里的 `sk_` 是**平台 API Key**，用于 AgentHUB→pi-web 运行测试；与 pi-web 的登录 Cookie 无关，也不应下发给浏览器。
- 生产建议：AgentHUB 与 pi-web 同内网/同机；反向代理仅暴露 pi-web 的 30141；AgentHUB 8791 不暴露公网；配置 `AGENTHUB_MASTER_KEY`/`AGENTHUB_API_TOKEN` 为高强度随机值并备份数据目录。
- AgentHUB 导入的 zip/输出仍要过 pi-web 自己的导入校验；不要因为“来自 AgentHUB”就跳过信任/权限检查。
- 搜索是无状态只读接口，可在 pi-web 侧加短期缓存/限流；AgentHUB 自身目前是单进程 SQLite，读写串行，适合内部小规模使用。

## 6. 当前状态与下一步

- 已可用：AgentHUB 启动种子包（7 个）、搜索 API `/api/v1/search`、包详情/文件/校验/导出、独立工作台。
- 待做（需在 pi-web 仓库实施，需用户确认）：
  - `lib/agenthub-client.ts` + BFF 搜索/导出代理路由；
  - Agents 管理页的 AgentHUB 搜索/导入 UI；
  - 真实 rocky 环境联调（AgentHUB 部署在 rocky 或经 SSH 反向隧道），用内置种子包走通“搜索 → 详情 → 导入 pi-web 模板库 → 套用到项目”；
  - 之后再做“用平台内 Agent 检查/修复/运行测试”的 UI 入口（AgentHUB 侧已有 connections/runs/fix API）。


---

## 7. 2026-12-18 更新：登录、发布与互动 API

AgentHUB 已从“管理工具”升级为面向普通用户的 Agent 广场；除本文上面的搜索/导出接口外，新增：

### 7.1 平台身份认证（浏览器会话）

```http
GET  /api/v1/auth/config   → { authDisabled, platformConfigured, platformPublicUrl?, registerMode?, oidc? }
POST /api/v1/auth/login    { username, password } → { user, expiresAt } + Set-Cookie: agenthub_sid=...
GET  /api/v1/auth/me       → { authenticated, user }
POST /api/v1/auth/logout   → { ok: true }，清 cookie
```

- `POST /api/v1/auth/login` 由 AgentHUB 服务端代理 sandbox-platform `/api/v1/auth/login`，**不保存密码**；成功后创建本地会话（SQLite `sessions`）并下发 HttpOnly/SameSite=Lax cookie（默认 7 天，`AGENTHUB_COOKIE_SECURE=1` 可加 Secure）。登录失败有 IP/用户名限流（10 次/分钟）。
- 服务端配置：`AGENTHUB_PLATFORM_URL`（默认 `http://127.0.0.1:3000`）、`AGENTHUB_PLATFORM_PUBLIC_URL`（登录页注册链接）。本地无平台时可 `AGENTHUB_AUTH_DISABLED=1` 以内置管理员浏览（生产禁止）。
- pi-web 若要把 AgentHUB 的用户身份映射到平台用户，可直接复用同一平台账号体系；pi-web 的登录 cookie 与 AgentHUB 的 cookie 独立（同名平台账号，各自签发会话）。

### 7.2 发布与个人中心 API（需要登录 cookie；管理员可管理全部）

```http
POST /api/v1/publish/preview?filename=x.zip   Content-Type: application/zip
      → { import, validation, draft, suggestions:{category,icon}, existingPackage, canPublish }
POST /api/v1/publish                          { importId, title?, description?, tags?, category?, icon?, version? }
      → 201 { import, version, validation, package }
PATCH /api/v1/packages/:name/meta             { title?, description?, tags?, category?, icon? }  (作者/管理员)
GET  /api/v1/me/packages                      → 我发布的（管理员看到全部）
GET  /api/v1/me/likes                         → 我收藏的
POST /api/v1/packages/:name/like              → { liked, likes }
POST /api/v1/packages/:name/versions/:version/install → { installs, downloadUrl, steps }
GET  /api/v1/categories                       → 分类及数量
```

- 发布规则：校验通过才可发布（`published`）；`name` 发布后是身份，官方包（`owner_id=0`）及他人已占用的名称不可使用；作者可上传新 `version` 发布更新；`GET /packages/:name/versions/:version/export` 下载计数、`install` 计安装数。
- 评分/搜索：`GET /api/v1/search?q=&category=&sort=recommended|new|downloads|likes&status=published&limit=`；返回 `icon/category/categoryName/ownerName/official/featured/downloads/installs/likes/tags/whenToUse/prompts/skills/score`。
- 管理接口（导入/连接/运行/测试/修复/审计）需要平台 `admin` 角色或服务端 API Token。

### 7.3 与 pi-web 的下一步对接

1. pi-web 的 Agents 管理页调用 AgentHUB 搜索/详情接口，并用「导出 zip → pi-web 模板库导入」完成安装（或使用 AgentHUB 的 `install` 接口返回的步骤指引）。
2. 如需“一键安装到 pi-web”，在 pi-web BFF 增加受管代理：验证登录/管理员 → 调 AgentHUB export → 走 pi-web 自身导入闸门；不要把 AgentHUB/平台凭据暴露给浏览器。
3. 普通用户发布后，pi-web 也可通过 `GET /api/v1/search?status=published` 发现并推荐这些配置包。
