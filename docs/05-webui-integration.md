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

启动时 `startServer()` 会自动执行 `seedBuiltins()`，从仓库 `seeds/` 幂等导入 7 个内置 Agents包并标记 `published`（已存在的 `name@version` 不覆盖）；`seeds/catalog.json` 提供图标/分类/精选展示属性。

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
- 7 个内置种子 Agents包（`seeds/`），启动自动幂等导入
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
