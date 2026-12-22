# WebUI 接入 AgentHUB 服务说明

> 面向：pi-web WebUI（当前测试 VM `127.0.0.1:30141` → rocky）或其它平台 WebUI。
> **最后核对：2026-12-18**。AgentHUB 已实现面向普通用户的 Agent 广场、Agent 平台账号登录、发布/收藏/安装/下载统计；WebUI 侧尚未改代码。本文按当前实际实现整理，可直接作为 WebUI 接入开发的接口契约。

## 0. 先看结论

WebUI 接入分两层，**建议按这个顺序做**：

| 阶段 | 目标 | 需要的接口/凭证 | 现状 |
|---|---|---|---|
| **A. 搜索 + 下载 + 导入 pi-web 模板库** | Agents 管理页搜索 AgentHUB、查看详情/README、导出 zip 并导入 pi-web | WebUI BFF 配 `AGENTHUB_URL` + `AGENTHUB_API_TOKEN`（服务端 Bearer）；`GET /api/v1/search`、`GET /api/v1/packages/...`、`GET .../export`；导入走 pi-web 自己的模板库导入 | **现在就能对接** |
| **B. 普通用户在 WebUI 内发布/收藏/安装/改信息** | 用户在 pi-web 已登录后，不再输密码，直接把操作归属到平台用户 | WebUI BFF 用当前用户平台 API Key 调 `POST /api/v1/auth/exchange` 换 `agenthub_sid` 会话 cookie，后续带该 cookie 调用户级接口 | **AgentHUB 已提供 exchange 接口**（2026-12-18 新增）；WebUI 侧需要接 |

不需要让浏览器直连 AgentHUB：默认推荐 **pi-web BFF 服务端调用**，浏览器只访问 pi-web 自己的 API/UI。

## 1. 推荐拓扑与网络

```text
浏览器 ──(pi-web 会话 Cookie)──▶ pi-web BFF / WebUI (:30141)
                                   │
                                   │  server-to-server
                                   │  ├─ Authorization: Bearer <AGENTHUB_API_TOKEN>   （服务调用：搜索/导出/管理）
                                   │  └─ 用户身份：X-Platform-API-Key → /api/v1/auth/exchange → Cookie agenthub_sid
                                   ▼
                              AgentHUB 服务 (:8791)
                                ├─ /api/v1/auth/*               平台账号登录 / API-Key 换会话
                                ├─ /api/v1/search · /packages   目录、详情、文件、导出
                                ├─ /api/v1/publish/*            用户发布（需用户会话）
                                ├─ /api/v1/me/* · /like · /install
                                └─ /api/v1/connections|runs|... 管理台（管理员）

Agent 平台（sandbox-platform，默认 :3000） ◀── 服务端校验账号/API Key
```

- **默认地址**：AgentHUB `http://127.0.0.1:8791`；Agent 平台 `http://127.0.0.1:3000`（sandbox-platform）。
- **当前联调环境（2026-12-18）**：
  - 本机 AgentHUB 在 `http://127.0.0.1:8791` 运行；
  - 本机 `127.0.0.1:3000` 通过 SSH 隧道转发到 rocky 的平台（`ssh -N -L 3000:127.0.0.1:3000 root@rocky`）；
  - pi-web 测试 VM 在 `http://127.0.0.1:30141`（端口转发到 rocky）；
  - VM 模板库已导入 `office-presentations@1.0.0` 做联动验证。
- **如果 pi-web 运行在 rocky，而 AgentHUB 在本机**：建立反向隧道让 rocky 的 `127.0.0.1:8791` 指向本机：
  ```bash
  ssh -N -R 8791:127.0.0.1:8791 root@rocky
  ```
  此时 pi-web 的 BFF 配 `AGENTHUB_URL=http://127.0.0.1:8791` 即可。
- **长期部署（推荐）**：把 AgentHUB 直接部署在 rocky（同机）：
  ```bash
  # rocky 上
  cd /opt/agenthub   # 或实际目录
  export AGENTHUB_PLATFORM_URL=http://127.0.0.1:3000
  export AGENTHUB_PLATFORM_PUBLIC_URL=http://127.0.0.1:3000
  export AGENTHUB_MASTER_KEY="$(openssl rand -hex 24)"
  export AGENTHUB_API_TOKEN="$(openssl rand -hex 24)"
  npm run serve      # 默认 127.0.0.1:8791
  ```
  pi-web BFF 的 `AGENTHUB_URL` 指向同机 `http://127.0.0.1:8791`，`AGENTHUB_API_TOKEN` 配同一值。
- AgentHUB 默认无数 CORS 响应头、默认绑定 `127.0.0.1`；不要把它直接暴露给公网或让浏览器跨域直连。若必须跨机，走反向代理终端 TLS + 强随机 token + 网络 ACL。

## 2. 启动与配置

### 2.1 AgentHUB 环境变量（完整见 `.env.example`）

| 变量 | 说明 |
|---|---|
| `AGENTHUB_HOST` / `AGENTHUB_PORT` | 默认 `127.0.0.1` / `8791` |
| `AGENTHUB_DATA_DIR` | 数据目录（SQLite、制品 artifacts、staging）；默认 `./data` |
| `AGENTHUB_PLATFORM_URL` | Agent 平台地址，默认 `http://127.0.0.1:3000`；用于登录与平台 API-Key 校验 |
| `AGENTHUB_PLATFORM_PUBLIC_URL` | 登录页“注册账号”链接的公开平台地址；可空 |
| `AGENTHUB_API_TOKEN` | 可选服务 Bearer token。设置后 `/api/v1/*`（除 `/api/v1/auth/*` 与 `/health`）必须带该 Bearer **或**已登录会话 cookie |
| `AGENTHUB_MASTER_KEY` | 连接 API Key 加密主密钥（保存 pi-web Connection 时需要；至少 8 位，生产用随机值） |
| `AGENTHUB_AUTH_DISABLED` | 仅本地开发：`1` 时跳过登录，以本地管理员（`id=-1`）使用；**生产不要设置** |
| `AGENTHUB_COOKIE_SECURE` | HTTPS 部署设 `1`，会话 cookie 加 `Secure` |
| `AGENTHUB_IMPORT_ROOTS` | 管理员按目录路径导入时允许的根目录（逗号分隔）；默认禁用，仅 zip 上传 |

启动时 `startServer()` 会自动执行 `seedBuiltins()`，从仓库 `seeds/` 幂等导入 8 个内置 Agents包并标记 `published`（已存在的 `name@version` 不覆盖）；`seeds/catalog.json` 提供图标/分类/精选展示属性。

当前内置 Agents包（搜索 `Agents包` 目录/详情可直接看到）：

| name | 标题 | 用途/关键词 | 来源/许可 |
|---|---|---|---|
| `office-presentations` | 演示文稿设计（PPT） | PPT/幻灯片/演示文稿/汇报/路演/做PPT | ZCode `presentations@0.2.10` — Apache-2.0 |
| `office-spreadsheets` | 电子表格分析（Excel） | Excel/xlsx/csv/表格/数据分析/报表/财务 | ZCode `spreadsheets@0.2.10` — Apache-2.0 |
| `office-documents` | Word 文档写作（DOCX） | Word/docx/文档/报告/合同/简历/公文 | ZCode `documents@0.2.10` — Apache-2.0 |
| `pdf-toolkit` | PDF 制作与处理 | PDF/转换/报告/简历/海报/合并/拆分/表单 | ZCode `pdf@0.2.11` — Apache-2.0 |
| `skill-creator` | 技能设计助手 | 技能/SKILL.md/提示词/工作流 | ZCode `skill-creator@0.1.0` — MIT |
| `web-ui-tester` | Web 界面测试助手 | Web/UI/浏览器/前端/测试/验收 | ZCode `browser-use@0.5.3` — MIT |
| `bundle-reviewer` | Agent 配置包检查与修复 | 配置包/检查/修复/校验/bundle/MCP | AgentHUB 自建示例 |

来源/许可详见 `seeds/SOURCES.md`；WebUI 展示详情时请保留来源/许可提示。

### 2.2 pi-web BFF 需要的环境变量

```bash
AGENTHUB_URL=http://127.0.0.1:8791
AGENTHUB_API_TOKEN=<与 AgentHUB 启动时相同的服务 token>
```

> 这两个变量只放 pi-web 服务端；**不要**放进 `NEXT_PUBLIC_*` 或前端 bundle。

## 3. 认证与权限（2026-12-18 现状）

### 3.1 服务调用：`AGENTHUB_API_TOKEN`

- 请求头：`Authorization: Bearer <AGENTHUB_API_TOKEN>`。
- 行为：当 AgentHUB 配置了该 token，除 `GET /health` 和 `/api/v1/auth/*` 外所有 `/api/v1/*` 都要求该 Bearer **或**已登录会话 cookie；否则 401 `{error:"unauthorized", code:"unauthorized"}`。
- 该 Bearer 被识别为服务管理员（`id=-1, username="service", role="admin"`），可调用管理接口（imports/connections/runs/test-suites/fix-proposals/audit/bulk exports），也可读取所有公开目录接口。
- **注意**：用服务 token 调用用户写接口（`publish`、`like`、`install`、`meta`）时，操作会落在 `service` 而非真实用户身上（`ownerId=-1`、审计 actor `service`）。**不要**用它代替普通用户身份发布/收藏/安装；用户级写操作用 §3.2 的 exchange 会话。

### 3.2 用户身份：平台账号 / 平台 API Key 交换

AgentHUB 使用 **Agent 平台（sandbox-platform）账号**作为身份源，不保存用户密码。

#### 方式 A：用户名密码登录（AgentHUB 自有 UI / 嵌入页）

```http
GET  /api/v1/auth/config
  → { authDisabled, platformConfigured, platformPublicUrl?, registerMode?, oidc? }

POST /api/v1/auth/login
  Content-Type: application/json
  { "username": "...", "password": "..." }
  → 200 { user: { id, username, email, role }, expiresAt }
    Set-Cookie: agenthub_sid=<random>; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800

GET  /api/v1/auth/me
  → 200 { authenticated: boolean, user: { id, username, email, role } | null }

POST /api/v1/auth/logout
  → 200 { ok: true } + 清 cookie
```

- AgentHUB 服务端转发到平台 `/api/v1/auth/login`，成功后写本地 `sessions` 表（只存 sid 的 SHA-256 哈希）；默认 7 天过期。
- 登录失败限流：每 IP 10 次/分钟，每 IP+用户名 10 次/分钟。
- 登出只清本地会话；不会调用平台吊销 refresh token（已知限制）。

#### 方式 B：平台 API Key 换 AgentHUB 会话（**WebUI BFF 推荐**）

pi-web 的 Web 会话里已经有当前用户的平台 API Key（`identity.session.apiKey`，`sk_...`）。WebUI 服务端可以免密换取 AgentHUB 会话：

```http
POST /api/v1/auth/exchange
  X-Platform-API-Key: sk_...
  # 或 Authorization: Bearer sk_...
  # 或 JSON body { "apiKey": "sk_..." }

  → 200 { user: { id, username, email, role }, expiresAt }
    Set-Cookie: agenthub_sid=<random>; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800
```

- AgentHUB 服务端用该 Key 调平台 `GET /api/v1/auth/me`（`X-API-Key`）验证并解析用户；无效 → 401 `bad_credentials`；账号非 active → 403；平台不可用 → 502。
- **WebUI 用法**：BFF 调用 `POST /api/v1/auth/exchange` 取得 `Set-Cookie` 中的 `agenthub_sid`，随后调用 AgentHUB 用户接口时在服务端带上 `Cookie: agenthub_sid=...`。可以在 pi-web 的会话缓存里按用户平台 Key 缓存该 cookie（到期/401 时重换，AgentHUB 重启后需重换），避免每次请求都向平台校验。
- 该接口在 `/api/v1/auth/*` 下，即使配置了 `AGENTHUB_API_TOKEN` 也允许用平台 Key 调用；`sk_` 永远不要下发给浏览器。
- 如果 WebUI 只想做搜索/安装（不涉及普通用户发布/收藏/安装），可以完全不使用 exchange，只用 §3.1 服务 token。

### 3.3 权限矩阵

| 能力 | 无需凭证（且未设 API Token） | 已登录用户（cookie） | 管理员（平台 `role=admin` 或服务 token） |
|---|---|---|---|
| `GET /health`、`/api/v1/auth/*` | ✅（auth 自身） | ✅ | ✅ |
| `GET /api/v1/search`、`/packages`、`/packages/:name`、版本详情、文件、`/categories` | ✅ 公开读 | ✅ | ✅ |
| `GET /api/v1/packages/:name/versions/:version/export`（下载 zip，下载计数 +1） | ✅ 公开读 | ✅ | ✅ |
| `POST /api/v1/publish/preview`、`POST /api/v1/publish` | ❌ 401 | ✅ 发布者归属自己 | ✅ 可发布/更新任意（管理员） |
| `PATCH /api/v1/packages/:name/meta` | ❌ | ✅ 仅自己包 | ✅ 任意包 |
| `POST /api/v1/packages/:name/like`、`.../install` | ❌ | ✅ | ✅（记在调用者） |
| `GET /api/v1/me/packages`、`/me/likes` | ❌ | ✅ | ✅（管理员的 me/packages 返回全部） |
| `POST /packages/:name/versions/:v/validate|publish|deprecate` | ❌ | ✅ 仅自己包 | ✅ |
| imports / connections / runs / test-suites / fix-proposals / audit / `POST /exports` | ❌ | ❌ 403 | ✅ |

- 身份识别只来自 cookie `agenthub_sid` 或 `AGENTHUB_API_TOKEN`；请求头 `X-Agenthub-User` 只作为审计 actor 的调试兜底，**不是认证**，不要用它做用户身份。
- 设置 `AGENTHUB_API_TOKEN` 后，上表“无需凭证”的公开 GET 也要求 Bearer 或会话 cookie；WebUI BFF 调所有 AgentHUB 接口时都带相应凭证即可。
- 错误统一为 `{ error: string, code?: string, details?: unknown }`；常见状态码：400 参数错误、401 未登录/凭证无效、403 权限/包名占用/官方保留、404 不存在、409 版本冲突/状态冲突、422 校验失败（`details` 为校验报告）、429 限流、502 上游平台/连接器失败。

## 4. 目录与搜索 API（WebUI 搜索接入用）

### 4.1 搜索 / 列表

```http
GET /api/v1/search?q=<关键词>&category=<分类>&sort=<recommended|new|downloads|likes>&status=published&tag=<标签>&limit=20
Authorization: Bearer <AGENTHUB_API_TOKEN>   # 若配置了 token

GET /api/v1/packages/search?...              # 同一响应的别名
GET /api/v1/packages?q=&category=&sort=&status=  # 返回 { packages: [...] }（不分页）
```

- `q`：自由文本（中英文）；匹配 `name`、`title`、`tags`、`skills`、`whenToUse`、`description`、`prompts`、来源字段，并按权重排序；支持空格分词，中文无空格短语允许 bigram 兜底。
- `status=published`：公开广场只展示已发布；`tag` 精确标签过滤；`category` 取值为 `office | dev | testing | content | productivity`。
- `sort`：`recommended`（默认：精选 + 下载/安装/喜欢权重）、`new`（最新版本创建时间）、`downloads`、`likes`；带 `q` 时先按相关度，再按 sort 兜底。
- `limit`：1–100（search 默认 20）；`total` 是过滤后的总数，不是当前页数量。

响应（节选字段，全部为当前实现）：

```json
{
  "query": "PPT",
  "total": 2,
  "limit": 20,
  "items": [
    {
      "name": "office-presentations",
      "title": "演示文稿设计（PPT）",
      "description": "制作、编辑、排版、审阅和导出 PPT / 演示文稿……",
      "icon": "📽️",
      "category": "office",
      "categoryName": "办公效率",
      "ownerId": 0,
      "ownerName": "AgentHUB 官方",
      "ownerUsername": "AgentHUB 官方",
      "official": true,
      "featured": true,
      "downloads": 0,
      "installs": 0,
      "likes": 0,
      "tags": ["deck", "office", "ppt", "pptx", "slides", "演示文稿", "幻灯片"],
      "whenToUse": "当你需要制作或修改 PPT / 演示文稿 / 幻灯片……",
      "prompts": ["帮我根据这份大纲制作一份专业的 PPT（幻灯片）", "..."],
      "skills": ["pptx"],
      "source": { "format": "zcode-plugin", "originalName": "presentations/pptx", "originalVersion": "0.2.10", "uri": "zcode-plugins-official/presentations@0.2.10" },
      "latestVersion": "1.0.0",
      "latestStatus": "published",
      "versionCount": 1,
      "createdAt": "2026-12-17T...",
      "updatedAt": "2026-12-17T...",
      "score": 80,
      "versions": [
        { "version": "1.0.0", "status": "published", "digest": "sha256hex", "createdAt": "…", "publishedAt": "…" }
      ]
    }
  ]
}
```

- 搜索示例（当前内置种子）：`q=PPT` / `幻灯片` / `做PPT` → `office-presentations` 第一；`q=Excel` → `office-spreadsheets`；`q=PDF` → `pdf-toolkit`；`q=Web 测试` → `web-ui-tester`；`q=配置包检查` → `bundle-reviewer`。
- `official` 仅表示 `ownerId === 0`（官方内置）；普通用户发布的包 `official=false`，`ownerName` 为平台用户名。
- 文档字段：`description`/`whenToUse`/`source` 可能为 `null`；`prompts`/`skills`/`tags`/`versions` 总是数组；旧数据可能没有 `icon`（此时前端可按分类兜底）。

### 4.2 分类

```http
GET /api/v1/categories
→ {
  "total": 7,
  "categories": [
    { "id": "office", "name": "办公效率", "icon": "📊", "description": "PPT、Excel、Word、PDF 与日常办公文档", "count": 4 },
    { "id": "dev", "name": "开发与配置", "icon": "🛠️", "description": "...", "count": 2 },
    { "id": "testing", "name": "测试与质检", "icon": "🧪", "description": "...", "count": 1 },
    { "id": "content", "name": "内容创作", "icon": "🎨", "description": "...", "count": 0 },
    { "id": "productivity", "name": "效率通用", "icon": "✨", "description": "...", "count": 0 }
  ]
}
```

分类固定为以上 5 个；count 基于当前全部包（不按 status 过滤）。

### 4.3 详情 / 版本 / 文件 / 导出

```http
GET /api/v1/packages/:name
→ {
  "package": {
    "name", "title", "description", "createdAt", "updatedAt",
    "icon", "category", "categoryName",
    "ownerId", "ownerName", "ownerUsername", "official", "featured",
    "downloads", "installs", "likes",
    "tags", "whenToUse", "prompts", "skills", "source",
    "liked": false,        // 带用户 cookie 时为该用户是否已喜欢
    "isOwner": false       // 带用户 cookie 时为作者/管理员
  },
  "versions": [
    { "id", "packageName", "version", "channel", "title", "description",
      "manifest": { ...完整 .pi/bundle.json... }, "source", "digest", "artifactRef",
      "status": "published", "report", "createdAt", "publishedAt" }
  ]
}

GET /api/v1/packages/:name/versions/:version
→ { "version": {...同上 VersionRow...}, "files": [".pi/bundle.json", ".pi/skills/pptx/SKILL.md", "readme.md"], "validation": { "schemaVersion":1, "ok":true, "issues":[...], "summary":{...} } }

GET /api/v1/packages/:name/versions/:version/files/<path>
  路径每一段都要 encodeURIComponent，例如
  /api/v1/packages/office-presentations/versions/1.0.0/files/.pi/skills/pptx/SKILL.md
→ { "path": ".pi/skills/pptx/SKILL.md", "size": 1234, "content": "..." }
  二进制或 >2MB 不可内联预览：{ "path", "size", "base64" } 或 413

GET /api/v1/packages/:name/versions/:version/export
→ application/zip（.pi/bundle.json + .pi/**；同时 downloads +1；含 Content-Disposition）
```

- 详情路由的 `package` 已按作者/管理员 `meta` 覆盖值合并显示 title/description/tags；`versions` 里是原始版本记录。
- WebUI 若要显示 README：优先取 `readme.md`，否则 `AGENTS.md`；没有则展示 `package.description`。
- `export` 不要求用户登录（若配置 `AGENTHUB_API_TOKEN` 则 BFF 需带服务 token 或用户会话）；它会计入下载数，但不会计安装数。

## 5. 用户发布与互动 API（WebUI 免密集成用）

以下接口都需要用户会话（cookie `agenthub_sid`）；WebUI BFF 用 §3.2 exchange 获取会话后调用。若用 `AGENTHUB_API_TOKEN` 调用，会以 service 管理员身份执行，**不适合**代表普通用户。

### 5.1 发布新 Agents包 / 新版本

```http
POST /api/v1/publish/preview?filename=demo.zip
Content-Type: application/zip
Body: raw zip bytes
→ 201 {
  "import": { "id": "importId", "status": "previewed", "packageName": "demo", "packageVersion": "1.0.0", "format": "claude-plugin", ... },
  "validation": { "schemaVersion":1, "ok":true, "issues":[], "summary":{ "errors":0, "warnings":0, ... } },
  "draft": { "name": "demo", "title": "...", "description": "...", "version": "1.0.0", "tags": [...], "prompts": [...], "whenToUse": "...", "skills": ["..."], "source": {...} },
  "suggestions": { "category": "office", "icon": "📊" },
  "existingPackage": null | { "name", "ownerUsername", "official": true|false, "canPublishNewVersion": true|false },
  "canPublish": true|false
}
```

- 支持 zip 格式：Claude Code Plugin、Agent Skills、AGENTS.md、MCP `.mcp.json`/`server.json`、APM、以及已规范的 `.pi/bundle.json`（与 CLI 导入相同）；最大 200MB。
- `validation.ok=false` 时不能发布；错误的 `details`/`issues` 直接展示给用户。
- 校验失败字段示例：`details.issues[]` 同版本详情里的 `validation.issues`。

```http
POST /api/v1/publish
Content-Type: application/json
Cookie: agenthub_sid=...
{
  "importId": "上一步的 import.id",
  "title": "可选：覆盖标题（≤200）",
  "description": "可选：覆盖简介（≤5000）",
  "tags": "可选：逗号分隔或数组（≤20 个，每个 ≤40）",
  "category": "可选：office|dev|testing|content|productivity",
  "icon": "可选：Emoji/短文本，≤16",
  "version": "可选：覆盖版本号（需新版本；不建议绕过版本冲突）"
}
→ 201 { "import": {...applied...}, "version": {...VersionRow...}, "validation": {...}, "package": {...详情 package 视图...} }
```

规则与错误：

- 校验不通过 → 422 `{code:"validation_failed", error, details: validation}`；
- 包名已被官方内置（`ownerId=0`）占用且非管理员 → 403 `package_name_reserved`；
- 包名已被其他用户占用 → 403 `package_name_taken`；
- 同名版本已存在 → 409 `version_exists`（作者需提高 `version` 后重新上传）；
- 上传后 `importId` 只能被上传者本人或管理员发布；预览暂存有生命周期，失败后重新 preview。
- 发布直接落 `published`（当前没有审核队列）。

### 5.2 更新展示信息（仅作者/管理员）

```http
PATCH /api/v1/packages/:name/meta
{ "title"?, "description"?, "tags"?, "category"?, "icon"? }
→ 200 { "package": {...} }
```

只改展示覆盖值，不改变已发布 bundle 本体；`title`/`description`/`tags` 传空可清除覆盖恢复 bundle 声明。

### 5.3 喜欢 / 安装 / 个人中心

```http
POST /api/v1/packages/:name/like       → 200 { "liked": true|false, "likes": number }   # 切换
POST /api/v1/packages/:name/versions/:version/install
                                       → 200 { "installs": number, "downloadUrl": "/api/v1/packages/.../export", "steps": ["…"] }
GET  /api/v1/me/packages               → { "packages": [搜索项同构...] }   # 作者=自己；管理员返回全部
GET  /api/v1/me/likes                  → { "packages": [...] }             # 自己收藏的
```

- `install` 只记录安装次数并返回安装步骤；**真正的安装**仍是 WebUI 下载 zip 后走 pi-web 模板库导入。
- 如果 WebUI 用服务 token 调 `install`，installs 计数会计到 service 操作上（audit actor `service`）；应使用用户会话 cookie 调用以归属到用户。

## 6. WebUI 参考实现

> 以下代码放在 pi-web 服务端（如 `lib/agenthub-client.ts` + `app/api/agenthub/*`）。pi-web 代码在 `pi-web-110` 分支。

### 6.1 服务端客户端

```ts
// lib/agenthub-client.ts
export interface AgentHubSearchItem {
  name: string;
  title: string;
  description: string | null;
  icon: string;
  category: string;
  categoryName: string;
  ownerId: number;
  ownerName: string;
  ownerUsername: string;
  official: boolean;
  featured: boolean;
  downloads: number;
  installs: number;
  likes: number;
  tags: string[];
  whenToUse: string | null;
  prompts: string[];
  skills: string[];
  source: Record<string, unknown> | null;
  latestVersion: string | null;
  latestStatus: string | null;
  versionCount: number;
  score?: number;
}

function config(): { baseUrl: string; token: string } {
  const baseUrl = process.env.AGENTHUB_URL?.replace(/\/+$/, "");
  if (!baseUrl) throw new Error("AGENTHUB_URL is not configured");
  return { baseUrl, token: process.env.AGENTHUB_API_TOKEN ?? "" };
}

export async function agentHubFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const { baseUrl, token } = config();
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const res = await fetch(`${baseUrl}${path}`, { ...init, headers, cache: "no-store" });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`AgentHUB ${res.status}: ${text.slice(0, 300)}`);
  }
  return res;
}

export async function searchAgentHub(q: string, options: { category?: string; sort?: string; limit?: number } = {}) {
  const params = new URLSearchParams({ status: "published", limit: String(options.limit ?? 20) });
  if (q.trim()) params.set("q", q.trim());
  if (options.category) params.set("category", options.category);
  if (options.sort) params.set("sort", options.sort);
  const res = await agentHubFetch(`/api/v1/search?${params.toString()}`);
  return (await res.json()) as { query: string; total: number; limit: number; items: AgentHubSearchItem[] };
}

export async function getAgentHubPackage(name: string) {
  const res = await agentHubFetch(`/api/v1/packages/${encodeURIComponent(name)}`);
  return res.json() as Promise<any>;
}

export async function exportAgentHubBundle(name: string, version: string): Promise<Response> {
  return agentHubFetch(
    `/api/v1/packages/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}/export`,
  );
}
```

### 6.2 BFF 路由（Next.js App Router 示例）

```ts
// app/api/agenthub/search/route.ts
import { NextResponse } from "next/server";
import { requireUserIdentity } from "@/lib/web-session";
import { searchAgentHub } from "@/lib/agenthub-client";

export async function GET(req: Request) {
  const identity = requireUserIdentity(req);
  if (!identity.ok) return NextResponse.json({ error: "登录已失效" }, { status: 401 });
  const url = new URL(req.url);
  try {
    const result = await searchAgentHub(url.searchParams.get("q") ?? "", {
      category: url.searchParams.get("category") ?? undefined,
      sort: url.searchParams.get("sort") ?? undefined,
      limit: Math.min(50, Number(url.searchParams.get("limit") ?? 20) || 20),
    });
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 502 });
  }
}
```

管理员下载 AgentHUB 包并导入 pi-web 模板库：

```ts
// app/api/agenthub/packages/[name]/versions/[version]/import/route.ts
// 1) const identity = requireAdminIdentity(req); if (!identity.ok) 返回 401/403
// 2) const zip = await exportAgentHubBundle(name, version);
// 3) 复用 pi-web 现有模板库导入路径（校验体积/zip 结构/.pi 路径/凭据/MCP/信任），不要绕过服务端闸门
//    也可 BFF 内部调用现有 POST /api/bundles 的同一实现；成功返回 { ok, name, version, replaced }
```

> pi-web 现有模板库上传接口（见 `pi-web-110/app/api/bundles/route.ts`）支持 `POST /api/bundles?filename=xxx.zip` + `application/octet-stream` raw zip（需管理员会话 cookie）；服务端内部调用应直接复用其落库函数或走带内部凭证的请求，不要用浏览器 cookie 拼。

用户会话桥接（WebUI BFF 内，用于代表当前用户发布/收藏/安装）：

```ts
// 伪代码：在 BFF 内按请求获取 AgentHUB 用户会话 cookie
async function agentHubUserCookie(platformApiKey: string): Promise<string> {
  const { baseUrl } = config();
  const res = await fetch(`${baseUrl}/api/v1/auth/exchange`, {
    method: "POST",
    headers: { "X-Platform-API-Key": platformApiKey },
  });
  if (!res.ok) throw new Error(`AgentHUB auth exchange failed: ${res.status}`);
  const setCookie = res.headers.get("set-cookie") ?? "";
  return setCookie.split(";")[0]; // agenthub_sid=...
}
// 后续：fetch(`${baseUrl}/api/v1/publish`, { headers: { Cookie: cookie, "Content-Type": "application/json" }, body: ... })
```

`platformApiKey` 来自 pi-web WebSession 的 `identity.session.apiKey`（平台 API Key，仅在服务端）；建议按用户/会话缓存 `agenthub_sid`（在 401 或过期时重新 exchange）。

### 6.3 建议的 WebUI UI 入口

1. **设置 → Agents 管理 / 新建项目选择 Agents包**：搜索框调用 BFF `/api/agenthub/search`，展示图标、标题、`name@version`、作者（官方标记）、分类、简介、标签、下载/安装/喜欢、适用场景/推荐提示；点击看详情抽屉（README、技能、文件、版本、来源/许可）。
2. **安装按钮**（管理员或按 pi-web 权限）：BFF 下载 `export` zip → pi-web 模板库导入；成功后刷新 pi-web Agents 管理列表；失败展示 AgentHUB/pi-web 具体校验错误。
3. **发布入口**：
   - 第一阶段（最省事）：链接到 AgentHUB 页面 `/#/publish`（用户用平台账号登录，AgentHUB 自身发布流程已完整）。
   - 第二阶段（WebUI 内闭环）：BFF 用当前用户平台 Key exchange 会话；在前端提供上传 zip → 调 `/publish/preview` → 展示校验与元数据表单 → `/publish`；需要用户选择平台 `sk_` 吗？不需要——pi-web 服务端已有用户平台 API Key，但用户授权/权限语义需在产品上说明。
4. **喜欢/收藏/我的发布**：用 exchange 会话调 `/like`、`/me/*`；或在 WebUI 内只展示统计并外链到 AgentHUB。
5. **Agent 工具（后续）**：给会话内 Agent 增加 `agenthub_search_agents` / `agenthub_inspect_bundle`（通过 pi-web BFF 服务 token 调用），遵守 pi-web 的确认/信任/项目信任边界；不要让模型自动安装未确认的包。

## 7. 安全与运维注意事项

- `AGENTHUB_API_TOKEN`、`AGENTHUB_MASTER_KEY`、平台 `sk_` 只能留在服务端；禁止 `NEXT_PUBLIC_*`、URL query、日志、SSE 事件或错误详情回显。
- AgentHUB 无 CORS；WebUI 必须服务端代理。反向代理时保留原始路径，不要把 8791 暴露公网。
- 导入 pi-web 时仍必须经过 pi-web 自己的模板库闸门（路径白名单、凭据拦截、MCP/models 校验、项目信任、扩展执行信任）；不要因为“来自 AgentHUB”跳过。
- 发布内容（README/SKILL/AGENTS.md/扩展）是**不可信用户内容**：WebUI 渲染 Markdown 要防 XSS（AgentHUB 自身已做转义后渲染）；安装后扩展代码需走 pi-web 信任提示。
- 官方内置包（`ownerId=0`）不能被普通用户覆盖；管理员可操作全部但审计会记录 actor。
- 生产启用 HTTPS + `AGENTHUB_COOKIE_SECURE=1`；`AGENTHUB_AUTH_DISABLED` 绝不能在公网/生产设置。
- AgentHUB 单进程 SQLite（WAL）适合内部规模；不要直接用多实例共享同一个 `data/` 目录；备份 `data/` 目录（包含 SQLite、artifacts、staging）。

## 8. 当前实现状态与验收清单

**已可用（2026-12-18）**：

- Agent 平台账号密码登录 + 平台 API Key 换会话（`/auth/login`、`/auth/exchange`、`/auth/me`、`/auth/logout`、`/auth/config`）
- 搜索 / 列表 / 分类 / 详情 / 版本 / 文件预览 / 导出 zip / 下载计数
- 用户发布（preview/publish）、新版本、名称保护、元数据编辑、喜欢/收藏、安装计数、我的发布/收藏
- 8 个内置种子 Agents包（`seeds/`），启动自动幂等导入
- 管理台（导入/连接/运行/测试/修复/审计）API + Web 页面

**已知未做 / 限制**：

- pi-web 侧 BFF 代理与 UI 入口尚未实现（本文档就是供该工作使用）；
- 无 CORS；如浏览器直接调用 AgentHUB 需额外代理或补 CORS 策略（不推荐）；
- 登录/登出不会吊销平台 refresh token（只清 AgentHUB 本地会话）；
- 没有审核队列/评论/评分；发布后直接 public；
- 管理员角色只来自平台 `role=admin` 或服务 token；未做细粒度 RBAC；
- AgentHUB 自身没有独立部署脚本/Dockerfile；当前本机进程 + SSH 隧道用于演示；
- `/api/v1/packages` 的 `status` 不传时含未发布版本，WebUI 公开检索请固定 `status=published`。

**建议 WebUI 接入验收步骤**：

1. `GET {AGENTHUB_URL}/health` → 200；
2. BFF 带服务 token 调 `GET /api/v1/search?q=PPT&status=published` → `office-presentations` 第一，字段齐全；
3. `GET /api/v1/packages/office-presentations` 与版本详情/文件 → README、技能、文件可读；
4. `GET .../export` 得到 zip；管理员导入 pi-web 模板库成功，出现在 pi-web Agents 管理；
5. 用当前用户平台 Key 调 `POST /api/v1/auth/exchange` → 拿会话 cookie → `GET /api/v1/auth/me` 为用户本人；
6. 该会话调 `POST /api/v1/publish/preview`（zip）→ `/publish` 成功；`GET /api/v1/me/packages` 能看到并归属该用户；
7. 普通用户修改别人包/发布官方名 → 403；未登录调用户接口 → 401；
8. `POST /like`、`POST /install`、`GET /export` 后详情统计数值变化正确；
9. 断开/错误 token 返回 401/502 可读错误，不泄露上游密钥或内部堆栈。

---

## 9. 2026-12-18 追加：多身份平台、两类 Agents包与 HTTP MCP

> 本节是最新契约；与上文旧描述冲突时以本节和 `docs/06-mcp-and-apkg-publishing.md` 末尾“已实现”章节为准。

### 9.1 多身份平台（多个独立部署的 WebUI / 身份平台）

> **默认推荐拓扑（2026-12-18 用户确认）：一个 WebUI ↔ 一个 AgentHUB，共同部署并复用该 WebUI 的平台用户身份。** 此时只需旧的单平台 `AGENTHUB_PLATFORM_URL` / `AGENTHUB_PLATFORM_PUBLIC_URL`，不需要配置多 provider；跨 AgentHUB 的内容同步后置到 Phase 4。下面的多平台配置是可选兼容能力，用于“一个 AgentHUB 同时服务多个独立身份平台”的少数场景。详见 `docs/decisions/0004-one-hub-per-webui.md`。

AgentHUB 支持同时接入多个独立的身份平台（例如不同服务器上的 WebUI 各自连接自己的 sandbox-platform）。

**配置（二选一，设置后优先于旧的单平台变量）：**

```jsonc
// AGENTHUB_AUTH_PROVIDERS_FILE 指向的 JSON 文件，或直接放在 AGENTHUB_AUTH_PROVIDERS
{
  "providers": [
    { "id": "webui-a", "label": "WebUI A", "platformUrl": "http://127.0.0.1:3000", "publicUrl": "http://webui-a.example", "trustedAdmins": true },
    { "id": "webui-b", "label": "WebUI B", "platformUrl": "http://127.0.0.1:3100", "publicUrl": "http://webui-b.example" }
  ]
}
```

- `id` 是稳定标识（`^[a-z0-9][a-z0-9_-]{0,31}$`），**上线后不要改名**——它参与 `(providerId, externalUserId)` 身份映射。旧单平台配置自动注册为 `id="default"`，并保留“平台管理员=AgentHUB 管理员”的旧行为；显式多平台配置的 `trustedAdmins` 默认 `false`，必须显式信任某身份平台的管理员。
- **账号模型**：`accounts`（AgentHUB 规范账号，数字 id） + `external_identities(provider_id, external_user_id, account_id, ...)`。**不同平台即使数字用户 id 相同也是两个账号**；包的 `owner_id`、`package_likes.user_id`、会话和访问令牌都绑定规范账号 id。旧数据启动时自动迁移为 `provider="default"` 的外部身份。
- **登录 / 换票需指定 provider**：`POST /api/v1/auth/login` body 增加 `provider`；`POST /api/v1/auth/exchange` 用 `X-Auth-Provider` 头、query `provider` 或 body `provider`。只有一个 provider 时可以省略；多个 provider 省略返回 `400 provider_required`，未知 id 返回 `400 unknown_provider`。`GET /api/v1/auth/config` 新增 `providers[]`、`defaultProviderId`，旧的 `platformPublicUrl/registerMode/oidc` 仍返回第一个 provider 的值以兼容。Web 登录页在多 provider 时显示下拉选择。
- **管理角色**：`user.providerRole` 保存平台原始角色；`user.role` 是 AgentHUB 生效角色：仅当 `providerRole==="admin"` 且该 provider `trustedAdmins=true` 时才是 `admin`。
- **绑定同一人的多个平台账号**：
  - `GET /api/v1/auth/identities`：列出当前账号绑定的外部身份（providerId/providerLabel/username/email/providerRole）。
  - `POST /api/v1/auth/link`（需登录）：body `{ providerId?, username?, password? }` 或 `{ providerId?, apiKey? }`；向对应身份平台验证后把该外部身份绑定到当前规范账号。已经被其他账号绑定的身份返回 `409 identity_conflict`（不会自动合并账号）；重复绑定返回 `linked:"already_linked"`。
  - `POST /api/v1/auth/unlink`（需登录）：body `{ providerId }`；至少保留一个绑定身份，否则 `409 last_identity`。
  - 绑定后任一平台登录都会解析到同一规范账号，管理的包/收藏/令牌完全一致。
- **个人访问令牌（供 HTTP MCP / 自动化）**：
  - `POST /api/v1/auth/tokens` body `{ name?, expiresInDays? }` → 返回 `{ token: "ahub_...", accessToken }`，**令牌只显示一次**；数据库只存 sha256 哈希。
  - `GET /api/v1/auth/tokens` 列出（只含 prefix/角色/时间，不含原文）；`DELETE /api/v1/auth/tokens/:id` 撤销。
  - 服务端 `/api/v1/*` 也接受 `Authorization: Bearer ahub_...`（按创建时的角色授权；不再是 Cookie 专属）。`AGENTHUB_API_TOKEN` 服务管理员 token 仍保留，仅用于服务间调用。
- **WebUI BFF 接入**：每个 WebUI/身份平台在 BFF 里调用 `/auth/exchange` 时带上自己的 `X-Auth-Provider: <provider id>` 即可；同一个用户在不同 WebUI 上发布的内容可通过绑定合并到同一 AgentHUB 账号。

### 9.2 两类 Agents 包：`plain` 与 `apkg`

每个包的 `package` 视图、版本对象和列表项新增 `packageType: "plain" | "apkg"`（`encrypted` 布尔便捷字段）。**同一包一旦按某类型发布过版本，新版本必须保持相同类型**（否则 `409 package_type_mismatch`；preview 会返回 `typeConflict` 且 `canPublish:false`）。

#### 普通明文压缩包（`plain`，默认）

行为同前：`POST /api/v1/publish/preview` 上传 zip → `POST /api/v1/publish` → 导出 `.zip`。

#### 加密 APKG 包（`apkg`）

两条发布路径：

1. **上传明文 zip，选中 `packageType=apkg`（服务端加密打包）**
   - preview：`POST /api/v1/publish/preview?filename=x.zip&packageType=apkg&harden=true&pythonBytecode=false&compilePython=false&stripPythonDocstrings=false&watermarkMd=false&expiresAt=2030-01-01&maxImports=5`（或 `apkgOptions=<JSON>`）；MCP 用 `agenthub_preview_publish` 的 `packageType:"apkg"` + `apkgOptions`。
   - 服务端要求配置 `AGENTHUB_APKG_BIN`（完整发布方版 `apkg-publisher`）与 `AGENTHUB_APKG_RECIPIENT`（接收方公钥 JSON）；preview 仅预检可用性并把选项存入导入草稿。
   - publish：校验明文 bundle → 应用标题/简介/标签/版本覆盖 → 调 `apkg-publisher pack`（固定 argv、无 shell、超时/输出大小限制）→ 只把 `.apkg` 密文字节存入 `data/apkg-artifacts/<sha256>.apkg`；明文暂存目录立即删除，**不写入普通 artifacts 目录**。
   - `AGENTHUB_APKG_CUSTOMER` 固定 `--buyer`（同时用于水印与 header）；`watermarkMd=true` 需要配置客户标识。`AGENTHUB_APKG_TOOL` 可选透传为 `--apkg-tool`（把客户运行版打进 Python runtime）。
2. **直接上传已加密 `.apkg`**
   - preview 自动按 APKG2 魔数识别（显式传 `packageType=plain` 会返回 400 `package_type_mismatch`）；只解析明文 header（`name/title/description/version/channel/buyer/recipient/license`）；无 `.apkg` 打包依赖。
   - publish：`version` 已写入包体，传入不同版本返回 `400 version_locked`；标题/简介/标签/分类/图标可覆盖为展示元数据（不改包体）；只保存 `.apkg` 密文字节。

**APKG 包的不透明保证：**

- `GET .../versions/:version/files/*` → `403 { code: "encrypted_package" }`（不提供明文文件预览）。
- `GET .../versions/:version` 返回 `files: []`、`filesWithheld: true`、`apkg: {...}`（明文头/打包方式/接收方/许可/大小/指纹/选项），不返回明文文件清单。
- `GET .../versions/:version/export` 对 APKG 版本返回 **`.apkg`**（`Content-Type: application/octet-stream`，`Content-Disposition: <name>-<version>.apkg`），字节与存储的密文一致，`.apkg` header 的 sha256 即 version.digest。
- `POST /api/v1/exports` 多包导出遇到 APKG 版本时只放入 `<name>/<version>/<name>-<version>.apkg` 并在 `release.json` 标记 `packageType:"apkg"`；**绝不包含 `.pi/**` 明文**。
- 下载/安装接口同样只给出 `.apkg`；`recordInstall` 返回 `packageType` 和对应 `.apkg` 安装步骤。
- `validate` 对 APKG 版本返回存储的校验/头部摘要报告（不重新解密校验）。
- AgentHUB **不实现** `.apkg` 加解密、不调用 `open`/`seal`/`identity`、不读取私钥；`AGENTHUB_APKG_RECIPIENT` 只是公钥。

`GET /api/v1/capabilities`（公开）返回 `{ apkg: { available, recipientId, customer, watermarkAvailable, error? } }`；`GET /api/v1/auth/config` 不含路径等内部信息。

### 9.3 HTTP MCP：`POST /mcp`（Streamable HTTP，无状态）

- 使用 `@modelcontextprotocol/sdk` 的 `McpServer` + `StreamableHTTPServerTransport`，`sessionIdGenerator: undefined`、`enableJsonResponse: true`；每个请求独立鉴权，**无跨请求会话**。`GET/DELETE /mcp` 返回 405 `Allow: POST`。
- **鉴权（按请求头）**：
  - `Authorization: Bearer <AGENTHUB_API_TOKEN>` → 服务管理员（仅管理员/团队场景）；
  - `Authorization: Bearer ahub_...` → 个人访问令牌（推荐普通用户发布 Agent 使用）；
  - `Authorization: Bearer sk_...` 或 `X-Platform-API-Key: sk_...` → 平台 API Key，用 `X-Auth-Provider: <providerId>`（或 query `provider=`）指定身份平台；单 provider 可省略；每次调用经平台 `/api/v1/auth/me` 校验（30 秒短缓存）；返回普通用户身份；
  - 也接受 `X-AgentHUB-Token: <token>`；`AGENTHUB_AUTH_DISABLED=1` 时无凭证视为本地管理员。
  - 未认证返回 HTTP 401 + `WWW-Authenticate: Bearer realm="agenthub"`，错误体为 JSON-RPC error（`data.providers` 列出可用 provider）。
- **share_file 上传契约**：MCP 工具**不接受 base64 或服务端本地路径**。Agent 先在 pi-web 会话里调用内置 `share_file({ path })` 得到 `http(s)://<webui>/api/share/<token>`，再把该 URL 作为 `shareUrl` 传给工具。
  - 服务端必须配置 `AGENTHUB_SHARE_ORIGINS`（逗号分隔的 WebUI origin 列表；也支持 `HubServiceOptions.shareOrigins`）。未配置返回 `503 share_origin_not_configured`；不在列表返回 `403 share_origin_not_allowed`。
  - 只接受路径严格匹配 `/api/share/<token>`（token `[A-Za-z0-9_-]{16,64}`）、http/https、无凭据/query/hash；**不跟随重定向**（3xx → `502 share_fetch_redirect`），20 秒超时、最大 200MB，404→`share_not_found`、410→`share_expired`；错误文案与日志不包含 URL/token。
  - pi-web 的 `share_file` 链接默认 30 分钟/10 次下载，AgentHUB 每次 validate/preview 会消耗一次下载次数；Agent 应只取一次并复用预览结果。`share_file` URL 前缀由 pi-web 管理员「对外访问地址」/`PI_WEB_PUBLIC_URL` 决定，需保证 AgentHUB 所在服务器能访问到该地址。
- **工具列表**（全部返回 JSON 文本，错误为 `isError:true` + JSON `{error, code, status?, details?}`）：

| 工具 | 输入 | 说明 |
|---|---|---|
| `agenthub_whoami` | — | 当前账号/provider/角色、apkg 能力、shareOrigins 是否配置 |
| `agenthub_search_packages` | `query?, category?, tag?, sort?, limit?` | 搜索已发布 Agents 包 |
| `agenthub_list_categories` | — | 分类及计数 |
| `agenthub_get_package` | `name, version?` | 包详情/版本列表/选中版本详情（APKG 只返回明文头） |
| `agenthub_list_my_packages` | — | 当前账号拥有的包 |
| `agenthub_validate_bundle` | `shareUrl, filename?` | 拉取并校验 zip 或解析 .apkg 头，不落草稿 |
| `agenthub_preview_publish` | `shareUrl, filename?, packageType? ("plain"\|"apkg"), apkgOptions?` | 生成预览，返回 `importId/validation/draft/existingPackage/canPublish/packageType/apkg`；不发布 |
| `agenthub_publish_package` | `importId, title?, description?, tags?, category?, icon?, version?` | 正式发布预览草稿；先由 Agent 展示预览并取得用户确认 |
| `agenthub_update_package_meta` | `name, title?, description?, tags?, category?, icon?` | 修改自己包的展示信息 |
| `agenthub_export_bundle` | `name, version?` | 普通包返回 zip；APKG 只返回 `.apkg`（≤4MB 附 base64，否则用 `downloadUrl` 带 Bearer 下载） |

- pi-web 接入示例（服务端 MCP 配置，HTTP 服务器端运行）：
  ```json
  {
    "mcpServers": {
      "agenthub": {
        "url": "http://<agenthub-host>:8791/mcp",
        "headers": { "Authorization": "Bearer ${AGENTHUB_USER_TOKEN}" }
      }
    }
  }
  ```
  令牌由用户在 AgentHUB「我的 → MCP 访问令牌」创建（或 BFF 用平台 API Key + `X-Auth-Provider` 代理注入；不要把令牌写进共享配置包或 `.pi/mcp.json` 提交到包）。pi-web 的 HTTP MCP 由其服务器发起请求，因此 AgentHUB 需对 pi-web 服务器可达；AgentHUB 拉取 `share_file` 链接则需对 pi-web 的对外地址可达。

### 9.4 本轮新增/变更 API 速查

- 认证：`GET /auth/config`（+`providers/defaultProviderId`）、`POST /auth/login`（+`provider`）、`POST /auth/exchange`（+provider）、`GET /auth/identities`、`POST /auth/link`、`POST /auth/unlink`、`GET/POST /auth/tokens`、`DELETE /auth/tokens/:id`。
- 能力：`GET /api/v1/capabilities`。
- 发布：`POST /api/v1/publish/preview` 支持 `.apkg` 字节与 query 参数 `packageType`、`harden`、`hardenPython`、`pythonBytecode`、`compilePython`、`stripPythonDocstrings`、`watermarkMd`、`expiresAt`、`maxImports`（或 `apkgOptions` JSON）；`POST /api/v1/publish` async 发布，body 多了 `packageType`（需与 preview 一致）。
- 包视图：列表/详情/版本带 `packageType`、`encrypted`、`apkgMeta`；APKG 版本 `files: []`、`filesWithheld: true`。
- MCP：`POST /mcp`。

### 9.5 配置项速查（新增）

| 变量 | 作用 |
|---|---|
| `AGENTHUB_AUTH_PROVIDERS_FILE` / `AGENTHUB_AUTH_PROVIDERS` | 多身份平台配置（二选一；覆盖单平台变量） |
| `AGENTHUB_SHARE_ORIGINS` | 允许的 `share_file` WebUI origin，逗号分隔；不配置则 MCP 上传不可用 |
| `AGENTHUB_APKG_BIN` | 服务端完整版 `apkg-publisher` 可执行文件（只用于 `pack`） |
| `AGENTHUB_APKG_RECIPIENT` | 接收方公钥 JSON 路径（可公开分发，不是私钥） |
| `AGENTHUB_APKG_CUSTOMER` | 固定客户标识（`--buyer`；水印必需） |
| `AGENTHUB_APKG_TOOL` | 可选客户运行版路径（`--apkg-tool`） |
| `AGENTHUB_APKG_TIMEOUT_MS` | 打包超时，默认 300000 |


### 9.6 推荐部署拓扑与后续同步

- **一个 WebUI 对应一个 AgentHUB**（同机/同环境共同部署）：WebUI BFF 用当前用户的平台 API Key 调 `POST /api/v1/auth/exchange`（单平台可省略 `provider`）换会话；Agent 调 `/mcp` 用个人令牌或平台 API Key（单平台可省略 `X-Auth-Provider`）。用户身份即该 WebUI 的平台身份，无需账号绑定。
- 每个 AgentHUB 独立维护自己的包、版本、统计、审计与 `data/`；不同 AgentHUB 之间暂不共享内容与用户。跨实例同步/镜像/离线快照留到 Phase 4 设计（优先只同步已发布版本与展示元数据，`.apkg` 作为不透明密文复制、不解密，不同步 SQLite 数据目录/草稿/会话/审计）。
- 仅当确实需要“一个 AgentHUB 对应多个独立身份平台”时，使用 §9.1 的 `AGENTHUB_AUTH_PROVIDERS` 与账号绑定功能。


---

## 10. 官方已审核标记与 WebUI 直装/更新（2026-12-19）

### 10.1 标记语义

- 审核是**按版本摘要（digest）绑定**的，不是按包名绑定。`package_reviews(package_name, version, digest, status, reviewer, note, ...)`，状态 `approved` / `rejected` / `revoked`；无记录为 `unreviewed`。版本摘要变化时旧审核自动失效。
- **包级 `reviewed: true` 的条件**：该包**最新已发布版本**为 `published` 且审核 `approved` 且审核摘要与版本摘要一致。
  - 作者发布新版本后，新版本默认未审核 → 旧审核记录仍在但包立即 `reviewed:false` 并退出 reviewed feed，直到管理员批准新版本。
  - 已有旧版本 `reviewed` 字段仍可单独为 true（按版本字段），但包级标记/直装 feed 按最新发布版本判断。
- 公开包列表/搜索/详情/版本对象新增：
  - package：`reviewed`、`reviewedVersion`（未审核为 null）、`reviewedAt`
  - version：`reviewed`（仅 published + 摘要匹配 approved 才为 true）、`reviewedAt`
  - 列表/搜索支持查询参数 `reviewed=1`（仅返回包级已审核）
- 内置种子包启动时自动写入 approved 审核（审核人 `AgentHUB 官方`；`ensureReviewApproved` 不覆盖已有撤销）；`seeds/catalog.json` 条目可写 `"reviewed": false` 关闭自动审核。普通用户发布的新包默认未审核。
- Web UI：卡片/详情/版本列表展示「✓ 官方已审核」；Agents 包列表新增「✓ 官方已审核」筛选；管理台新增「官方审核」页签（通过/拒绝/撤销 + 备注）。

### 10.2 管理员审核 API

- `GET /api/v1/reviews[?status=approved|rejected|revoked|unreviewed|stale]`（管理员）：返回所有版本的审核状态，含 `packageName/version/title/ownerName/packageType/digest/versionStatus/reviewStatus/reviewed/latestPublished/reviewer/note/updatedAt`。
- `POST /api/v1/packages/:name/versions/:version/review`（管理员）body `{ decision: "approved" | "rejected" | "revoked", note? }`：
  - 非管理员/作者本人返回 403；非 published 版本仅允许 `revoked`（否则 409 `version_not_published`）；非法 decision 返回 400。
  - 审核快照当前版本 digest；审计记录 `package.review.approved|rejected|revoked`。
  - 返回 `{ review, version, package }`（version/package 为最新审核状态视图）。
- 普通用户仍可通过 `GET /api/v1/packages/:name` 等公开接口看到 `reviewed` 布尔值，但看不到管理员备注（备注仅在 admin `/reviews` 与审计里）。

### 10.3 WebUI 直装/更新 feed（免管理员先拉取到平台管理中心）

仅面向最新已审核版本：

- `GET /api/v1/reviewed/packages?q=&category=&tag=&sort=&limit=` → `{ total, limit, items }`；每个 item 在普通包字段基础上增加 `reviewed:true`、`reviewedVersion`、`digest`、`sha256`、`reviewedAt`、`reviewedBy`、`downloadUrl`、`versionDownloadUrl`。
- `GET /api/v1/reviewed/packages/:name` → `{ package, version, reviewedAt, reviewedBy, digest, sha256, downloadUrl }`；`version` 含版本详情（`files`、`filesWithheld`、`validation`、APKG 的 `apkg` 头信息）。未审核/已撤销/最新发布版本未审核返回 `404 { code: "not_reviewed" }`。
- `GET /api/v1/reviewed/packages/:name/export` → 直接返回最新已审核版本产物：plain 为 `.zip`（`application/zip`），apkg 为 `.apkg`（`application/octet-stream`）；响应头：
  - `X-AgentHub-Version`、`X-AgentHub-Digest`（版本规范摘要：apkg 即文件 sha256，plain 为 draft digest，不用于校验 zip 字节）、`X-AgentHub-Export-Sha256`（本次下载字节的 sha256，可用于校验下载完整性）、`X-AgentHub-Package-Type`、`X-AgentHub-Reviewed-At`。
  - 导出同时记录下载计数与审计 `package.exported`。
- 建议 WebUI 直装/更新流程：
  1. 服务端调用 reviewed feed/detail（带 BFF 服务 token 或用户会话），把结果展示给用户并标「官方已审核」。
  2. 下载 `downloadUrl`（或 export 接口），校验 `X-AgentHub-Export-Sha256` 与字节；APKG 还可校验 `X-AgentHub-Digest` 等于文件 sha256。
  3. 走 pi-web 自己的导入/安装闸门（管理员/项目权限、路径/凭据/MCP/`.apkg` 许可校验、项目信任），不要因为来自 AgentHUB 跳过校验；安装后记录来源 `name@version`、digest 与 reviewedAt。
  4. 更新检查：按包名请求 `/api/v1/reviewed/packages/:name`，若返回的 `version.version` 比已安装新且 digest 不同，提示/执行更新；若返回 404 `not_reviewed`（被撤销或新版本未审核），**停止自动更新**并保留已安装版本，可提示管理员。
- 该 feed 只提供最新已审核版本，不需要管理员先把包上传到 pi-web 模板库；具体 pi-web 侧的直装/更新 API 与 UI 仍需 pi-web 仓库实现（本仓库未改 pi-web）。
- 安全边界：reviewed 只代表 AgentHUB 管理员审核通过，不替代 pi-web 的导入校验；`.apkg` 仍不透明，AgentHUB 不读写私钥、不解密；feed/export 是否对匿名开放取决于是否配置 `AGENTHUB_API_TOKEN`（配置时与其它 `/api/v1/*` 一样需要 token 或会话）。

### 10.4 轮询缓存、安装计数与运维接口（2026-12-22 追加）

- **ETag / 304**：`GET /api/v1/reviewed/packages` 和 `GET /api/v1/reviewed/packages/:name` 返回 `ETag`（响应体 sha256 前 32 hex）与 `Cache-Control: private, no-cache`、`Vary: Authorization, Cookie`。WebUI 轮询更新时把上次 `ETag` 放进 `If-None-Match`，无变化返回 `304` 空响应体。reviewed 详情里的 `validation.checkedAt` 固定为版本发布时间，保证 ETag 稳定。
- **直装/更新计数回写**：
  - 新接口 `POST /api/v1/reviewed/packages/:name/install`（需登录/用户令牌或服务令牌）：对当前最新已审核版本计数；body 可选 `{ "source": "pi-web-direct", "fromVersion": "1.0.0" }`；路由先解析最新已审核版本（未审核/撤销 404 `not_reviewed`）。
  - 既有 `POST /api/v1/packages/:name/versions/:version/install` 同样接受可选 body `{source, fromVersion}`，兼容旧调用。
  - 返回新增 `version`、`digest`、`reviewed`、`reviewedAt`，并原样回显 `source`/`fromVersion`；审计 `package.installed` 的 detail 记录 `packageType/digest/reviewed/source/fromVersion`。建议 WebUI BFF 用当前用户身份（用户会话或用户令牌）调用，以便安装计数与审计归属到用户；服务令牌也可用但 actor 为 `service`。
- **作者视角**：`GET /api/v1/me/packages` 的每个包额外返回 `latestPublishedVersion`、`reviewStatus`（`approved/rejected/revoked/unreviewed/stale`）、`reviewNote`、`reviewer`、`reviewedAt`、`reviewUpdatedAt`；个人中心新增「最新版本审核进度」列表显示状态与审核备注。
- **健康/运维**：`GET /health` 返回 `version`（当前 `0.3.0`）、`uptimeSeconds`、`time`；管理员接口 `GET /api/v1/admin/status` 返回计数（packages/versions/imports/accounts/identities/tokens/connections/runs/audits）、审核状态计数、APKG 能力、认证 provider 摘要、share origins 数量、`auditRetentionDays`。环境变量 `AGENTHUB_AUDIT_RETENTION_DAYS` 设置启动时清理早于 N 天的审计事件。
- **WebUI 前端**：首页新增「✓ 官方已审核 · 可直接安装」区块；详情页已审核版本显示可在 pi-web 直接安装/更新的提示；个人中心展示审核进度。部署与运维见 `docs/07-deployment.md`。
