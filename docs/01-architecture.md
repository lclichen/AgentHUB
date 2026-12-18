# AgentHUB 架构

> 状态：**Phase 1–3 MVP 已实现 + 规划**（2026-12-17）。已实现的模块与 API 见下文“实施状态（2026-12-17）”；其余为待实现设计（Phase 4/服务凭证等）。

## 1. 目标与非目标

### 目标

1. **规范配置包**：提供内部 Agent 配置包的单一规范（基于 pi-web `.pi/bundle.json`）、版本管理、元数据/用途说明、依赖关系与兼容性检查。
2. **入站兼容外部生态**：把外部格式（Claude Code Plugin / marketplace、Agent Skills、AGENTS.md、MCP `.mcp.json` / `server.json`、APM/OpenAPM）导入并规范化为内部 bundle，给出可审计的转换报告。
3. **集中目录与检索**：内部多个 WebUI 平台共用一个中心化 Agent 配置包服务，支持按需检索/发现、版本解析、离线同步/镜像与多包导出发布。
4. **接入 Agent 工作台**：配置 Agent WebUI 的 URL + API Key，调用其中的 Agent 做用户辅助、格式检查与修正、运行测试、直接调用。
5. **可信与可审计**：导入不静默执行外部代码；测试在隔离工作区；凭证只写不读；全程审计。

### 非目标（至少近期不做）

- 不做通用 Agent 运行时；运行时是 pi-web 的 AgentSession。
- 不重写 `.apkg` 加解密/许可/硬化；复用 `apkg-publisher`。
- 不再以“对外格式导出”为主线；先做好入站导入与内部规范/导出。
- 不做公网 Marketplace 支付/计费/商店；AgentHUB 是内部服务（“catalog, not hosted store”思路）。

## 2. 总体架构

```text
┌──────────────────────────────────────────────────────────────────────┐
│                         AgentHUB 控制面（本仓库）                     │
│                                                                      │
│  ┌────────────────┐   ┌─────────────────────┐   ┌─────────────────┐ │
│  │ Inbound Import │   │ Package Registry    │   │ Agent Workbench │ │
│  │ Pipeline       │──▶│ canonical bundles   │◀─▶│ Connections     │ │
│  │ detect→norm→   │   │ versions / search / │   │ Runs / Tests    │ │
│  │ report→apply   │   │ dependencies /export│   │ Validation      │ │
│  └────────────────┘   └──────────┬──────────┘   └────────┬────────┘ │
│                                  │                        │          │
│  ┌────────────────┐   ┌──────────▼──────────┐   ┌─────────▼────────┐ │
│  │ Secrets Vault  │   │ Catalog DB / Store  │   │ Run Orches-      │ │
│  │ (connections)  │   │ (files→SQLite/PG)   │   │ trator + SSE     │ │
│  └────────────────┘   └─────────────────────┘   └─────────┬────────┘ │
└───────────────────────────────────────────────────────────┼──────────┘
                                                            │ HTTP/SSE
                         ┌──────────────────────────────────┼──────────────────┐
                         ▼                                  ▼                  ▼
                  ┌─────────────┐                    ┌─────────────┐    ┌─────────────┐
                  │ pi-web      │  embed auth        │ pi-web      │    │ sandbox-    │
                  │ (Agent API) │◀───────────────────│ (template   │    │ platform    │
                  │ /api/agent  │  /api/embed/auth   │  library)   │    │ (identity / │
                  └─────────────┘                    └─────────────┘    │  containers)│
                                                                        └─────────────┘
                                         ┌─────────────┐
                                         │apkg-publisher│  CLI: pack/open（可选）
                                         └─────────────┘
```

### 4 个逻辑平面

1. **Package Plane**：canonical bundle 规范、校验、版本库、依赖/兼容检查、检索索引、多包导出。
2. **Import Plane**：外部格式识别、隔离解包、Adapter 映射、ImportReport、预览/应用。
3. **Agent Plane**：Connection 登记、凭证保管库、Connector（`PiWebConnector` 起步）、Run 生命周期、流式事件、取消/超时。
4. **Validation/Test Plane**：确定性校验器、Agent 辅助修复（生成 patch）、测试规格与运行编排、结果/产物归档。

横向支撑：Identity/RBAC、审计（`AuditEvent`）、配置、可观测性、限流/配额、秘密管理。

## 3. 已实现模块（Phase 0）

```text
src/
  cli.ts                     命令行：detect / import / validate
  validate.ts                bundle 目录轻量校验（路径/声明基本规则）
  importer/
    index.ts                 importDirectory() 门面 + treeDigest()
    detect.ts                标志文件识别
    paths.ts                 walkFiles()（跳过 symlink/忽略目录/上限）、路径规范化
    normalize.ts             名称/版本/标签/prompts/JSON 解析
    report.ts                Reporter：mapped/adapted/unsupported/findings/requiresReview
    frontmatter.ts           YAML frontmatter 解析与替换
    mcp-normalize.ts         ServerEntry 规范化 + Claude 占位符/未知字段告警
    write.ts                 writeBundleDraft()（路径校验后写 `.pi/bundle.json` 与文件）
    adapters/
      common.ts              copyTree/addFile/jsonText 等
      claude-plugin.ts       Claude Code Plugin → bundle draft
      agent-skills.ts        Agent Skills → bundle draft
      agents-md.ts           AGENTS.md → bundle draft
      mcp.ts                 `.mcp.json` → bundle draft
      mcp-registry.ts        MCP Registry `server.json` → bundle draft
```

数据流（已实现）：

```text
importDirectory(sourceDir)
  → detectFormat()
  → adapter(root) → { draft: CanonicalBundleDraft, report: ImportReport }
  → treeDigest 计算 source.digest
  → CLI: writeBundleDraft(draft, outDir) + validateBundleDirectory(outDir)
```

关键类型见 `src/importer/types.ts`。**没有**任何网络/数据库/UI/凭证代码。

## 4. 规划的数据模型

> 命名是设计建议，未落库；实现时先写迁移/模型，再写 API。

| 实体 | 关键字段 | 说明 |
|---|---|---|
| `Package` | `id`, `name`(唯一，大小写不敏感), `title`, `description`, `createdAt`, `updatedBy` | 包身份；`name` 发布后不改 |
| `PackageVersion` | `id`, `packageId`, `version`, `channel`, `digest`, `manifest`(JSON), `source`(JSON), `artifactRef`, `status`(`draft|review|published|deprecated`), `publishedAt` | 不可变版本；`name@version` 唯一；digest 为规范化内容 hash |
| `ImportJob` | `id`, `format`, `source`(path/uri/upload), `status`, `report`(ImportReport JSON), `draftRef`, `requiresReview`, `createdBy` | 预览/应用分离；可审计 |
| `ValidationReport` | `id`, `packageVersionId`, `stage`(`deterministic|agent`), `problems`, `warnings`, `suggestedPatch?`, `createdAt` | 确定性校验为权威；Agent 只给建议/补丁 |
| `Connection` | `id`, `name`, `kind`(`pi-web`|`a2a`|…), `baseUrl`, `secretRef`, `defaultProjectId`, `defaultMode`, `purposes[]`, `limits`, `enabled`, `lastHealth`, `createdBy` | 写时 API Key 进 Vault，表里只存引用 |
| `AgentRun` | `id`, `connectionId`, `purpose`, `input`(包版本/测试规格/prompt), `status`(`queued|running|succeeded|failed|cancelled|needs-human`), `summary`, `artifacts[]`, `startedAt/endedAt`, `error`, `usage` | 每次调用/测试一条 |
| `RunEvent` | `runId`, `seq`, `at`, `type`, `payload` | 归一化事件；原始 SSE 文本可另存引用 |
| `TestSuite` / `TestCase` | `id`, `packageVersionId`, `spec`(JSON/YAML), `createdAt` | 运行测试的声明式用例 |
| `TestResult` | `id`, `testCaseId`, `runId`, `verdict`(`pass|fail|error|needs-human|skipped`), `assertions[]`, `summary` | 逐条断言结果 |
| `AuditEvent` | `id`, `at`, `actor`, `action`, `target`, `outcome`, `detail` | 连接/密钥变更、导入、发布、运行、修复应用等 |

### 存储建议

- **Phase 0/1**：文件系统即可（导入产物、报告 JSON）。
- **Phase 2 起**：单机先用 **SQLite**（与 `sandbox-platform` 的 sqlite/postgres 双后端习惯一致），关键表不绑定方言，保留迁 PostgreSQL 的路径；大文件/transcript 放对象存储或 content-addressed 目录，DB 存摘要与引用。
- 版本/制品建议内容寻址（如 `sha256/<digest>`）+ 元数据索引；以后可平滑换 OCI/对象存储，见 ADR 0001。

## 5. 规划 API 轮廓

所有接口 `/api/v1` 前缀（设计草案；尚未实现）：

| 能力 | 方法与路径 | 备注 |
|---|---|---|
| 健康检查 | `GET /health` | 第一阶段服务骨架先提供 |
| 导入预览 | `POST /api/v1/imports` | 输入：上传 zip/目录引用/格式；返回 `ImportJob` + draft + `ImportReport`，**不落库发布** |
| 查看导入 | `GET /api/v1/imports/:id` | 返回报告/draft 摘要；可比较 `sourceDigest` 去重 |
| 应用导入 | `POST /api/v1/imports/:id/apply` | 人工确认后生成 `PackageVersion`（`draft` 或 `published`，按权限）；幂等 |
| 包列表/检索 | `GET /api/v1/packages?q=&tag=&capability=&page=` | 返回 L1 摘要（对齐 pi-web 发现元数据） |
| 包详情 | `GET /api/v1/packages/:name` | 版本列表、README/用途、能力、依赖、兼容性 |
| 版本详情/检查器 | `GET /api/v1/packages/:name/versions/:version` | 文件清单/预览/校验报告 |
| 发布/撤回 | `POST /api/v1/packages/:name/versions/:version/publish|deprecate` | 管理员/审批流；审计 |
| 导出 | `POST /api/v1/exports` | 多包/版本选择 → 内部格式清单或压缩包；加密发布交 apkg-publisher |
| 校验 | `POST /api/v1/packages/:name/versions/:version/validate` | 确定性校验 |
| 修复建议 | `POST /api/v1/packages/:name/versions/:version/fix-proposals` | 调连接的 Agent 生成 patch + 重新校验；需人工确认 |
| 连接管理 | `GET/POST /api/v1/connections`、`GET/PATCH/DELETE /api/v1/connections/:id` | API Key 写时加密；响应永不返回明文 |
| 测试连接 | `POST /api/v1/connections/:id/test` | 验证可达性/认证/项目可见性/能力；返回诊断 |
| 发起运行 | `POST /api/v1/runs` | body: `{connectionId, purpose, package?: {name,version}, prompt?, testSuiteId?, options}` |
| 运行查询/事件 | `GET /api/v1/runs/:id`、`GET /api/v1/runs/:id/events`（SSE） | 归一化事件流；支持重连/回放 seq |
| 取消运行 | `POST /api/v1/runs/:id/cancel` | 调用连接器 cancel（pi-web `abort`）+ 终止等待 |
| 测试用例 | `GET/POST /api/v1/test-suites`、`POST /api/v1/test-suites/:id/runs` | 绑定包/连接/规格 |

权限（建议）：

- 普通用户：读取已发布包、发起本人连接/运行/校验（受配额）。
- 包维护者：创建/导入草稿、提交审核、编辑自己包的版本（不直接覆盖已发布版本）。
- 管理员：发布/撤回、连接端点创建（尤其内网 URL）、密钥轮换策略、审计查看。
- 机器凭证：服务间调用使用独立 token（不在浏览器存储），记录 `service:*` 审计 actor。

## 6. Agent 接入与运行编排（概览）

详见 `docs/03-agent-integration.md`。

- **Connector 接口**（建议）：
  ```ts
  interface AgentConnector {
    testConnection(): Promise<ConnectionInfo>;
    createRun(input: AgentRunInput): Promise<AgentRunHandle>; // 流式事件由 handle 产出
    cancel(runId: string): Promise<void>;
  }
  ```
- **首版 `PiWebConnector`**：`/api/embed/auth` 换 `emba_` → `POST /api/agent/new` → 订阅 `GET /api/agent/[id]/events` SSE → `POST /api/agent/[id]` 发 `prompt`/`abort` → 归一化事件 → 收集结果/产物；处理 `extension_ui_request`（策略：拒绝/自动应答/标记 `needs-human`）。
- **后续 Connector**：A2A（Agent Card `/.well-known/agent-card.json` + JSON-RPC/SSE 任务）或其他 WebUI；都归一化到同一 RunEvent/结果模型。
- **测试隔离**：每个 runtime test 在临时项目/槽位/沙盒容器中安装待测包并运行用例；不接触生产项目、宿主凭据；扩展代码默认不可信。

## 7. 安全模型

| 面 | 措施 |
|---|---|
| 导入输入 | 大小/文件数/解压总量上限；拒绝绝对路径/`..`/符号链接；NUL/控制字符；zip 解包隔离；不执行导入内容 |
| 内容边界 | 只允许 pi-web bundle 路径布局；凭据文件名（`auth.json`、`ssh.json`、`.env*`、`*.pem|key|p12|pfx`、`credentials*`）永不进包/报告/覆盖；未知文件只报告不复制 |
| 外部 MCP | 只做配置映射，不自动安装/执行 registry packages；`${CLAUDE_*}` 等未支持占位符明确告警；MCP server 名/结构校验 |
| Agent 输出 | 视为不可信数据；修复只能产出 patch/草稿，经校验 + 人工确认才应用/发布；不自动写正式项目 |
| 连接凭证 | 服务器端加密（主密钥来自环境/KMS/OS keystore，具体在实现时定）；API 只返回 `hasKey`/掩码；日志/trace/SSE/转写脱敏；支持轮换/吊销 |
| 出站网络（SSRF） | baseUrl 仅 http/https，管理员可配置允许的主机/网段；禁止重定向携带凭证；阻止云元数据地址/回环除非显式本地开发允许 |
| 测试执行 | 临时强制隔离工作区/沙盒；工具权限最小化；超时、并发、配额；高风险操作需审批或自动拒绝；包内扩展视为可执行代码 |
| 审计 | 连接创建/测试/变更、密钥事件、导入应用、发布/撤回、运行开始/结束/取消、修复应用，全部 append-only 审计 |
| 平台自身 | 浏览器只持会话 cookie（或同源受保护 token）；平台/连接密钥仅在服务端；管理操作 RBAC；限流 |

## 8. 目录规划

```text
agenthub/
  src/
    cli.ts                 # 已实现
    validate.ts            # 已实现
    importer/              # 已实现（Phase 0）
    server/                # Phase 2：HTTP API 服务（待建）
    registry/              # Phase 2：包库/版本/检索/导出
    connectors/            # Phase 2/3：PiWebConnector 等
    runs/                  # Phase 3：运行编排/事件归一化
    vault/                 # Phase 2：连接凭证保管
    audit/                 # Phase 2：审计
  docs/                    # 已建
  schemas/                 # 雏形已建
  test/                    # 已建
```

实现新模块时保持小文件、纯函数可测（参考 pi-web 的测试组织但不要引入其框架依赖）。

---

## 9. 实施状态（2026-12-17）

已落地（代码位置）：

- `src/importer/zip.ts`：安全 zip 解包 + wrapper 剥离 + raw digest；`src/importer/adapters/{marketplace,apm,internal-bundle}.ts`。
- `src/validators/bundle.ts`：确定性 bundle 校验器（声明/路径/MCP/models/skills/agents/extensions）。
- `src/storage/store.ts`：SQLite schema/CRUD；`src/storage/artifacts.ts`：sha256 内容寻址制品库（目录不可变 + export zip）。
- `src/vault/secrets.ts`：AES-256-GCM Vault（`AGENTHUB_MASTER_KEY`）。
- `src/connectors/{types,fake,piweb}.ts`：Connector 契约/模拟连接器/pi-web 嵌入通道连接器。
- `src/tests/{assertions,runner}.ts` + `src/test-spec.ts`：测试规格/断言/套件执行。
- `src/services/hub.ts`：业务编排（导入 preview/stage/apply、包版本/发布/导出、连接/密钥、Run 事件/SSE/取消、测试套件/结果、修复提案/应用、审计）。
- `src/server/app.ts` + `public/`：HTTP API + SSE + 可选 Bearer Token + 静态工作台。
- `src/cli.ts`：`import`（目录/zip）、`import-marketplace`、`detect`、`validate`、`serve`。
- `seeds/`：8 个内置种子配置包，`startServer` 启动时通过 `hub.seedBuiltins()` 幂等发布；`HubService.searchPackages()` 提供加权搜索。

实际 API 路由（与 §5 草案的差异）：

- 已实现：`GET /health`；`GET /api/v1/search`（别名 `/api/v1/packages/search`）；`GET/POST /api/v1/imports`；`GET /api/v1/imports/:id`；`POST /api/v1/imports/:id/apply|discard`；`DELETE /api/v1/imports/:id`；`GET /api/v1/packages`、`GET /api/v1/packages/:name`、`GET .../versions/:version`、`GET .../files/*`、`POST .../validate|publish|deprecate`、`GET .../export`；`POST /api/v1/exports`；`GET/POST /api/v1/connections`、`GET/PATCH/DELETE /api/v1/connections/:id`、`POST .../test`；`GET/POST /api/v1/runs`、`GET /api/v1/runs/:id`、`GET .../events`、`POST .../cancel`、`GET .../results`；`GET/POST /api/v1/test-suites`、`GET /api/v1/test-suites/:id`、`POST .../runs`；`GET/POST /api/v1/packages/:name/versions/:version/fix-proposals`、`GET/POST /api/v1/fix-proposals/:id[/apply]`；`GET /api/v1/audit`。
- 未实现：独立 `/api/v1/validations` 资源、`POST /api/v1/imports` 的 marketplace 批量（仅 CLI）、`/api/v1/runs/:id/events` 的 Last-Event-ID 请求头回放（当前全量回放 + 客户端 seq 去重）、`.apkg` 打包、RBAC 角色、多实例同步。

存储：当前用单进程 `node:sqlite`（WAL）+ 本地内容寻址目录；迁移 PostgreSQL/对象存储的接口抽象尚未做，但表结构避免方言特性、digest/artifactRef 可迁移。


---

## 10. 2026-12-18：用户体系与 Agent 广场

- **认证**：`src/auth/platform-auth.ts`（sandbox-platform `/api/v1/auth/login|config|logout` 客户端）；`HubStore` 新增 `sessions`、`package_meta`、`package_likes`、`imports.owner_id/owner_username` 列（`ensureColumn` 自动迁移）。服务端 `src/server/app.ts` 用 `agenthub_sid` HttpOnly cookie 识别用户，管理员接口用 `requireAdmin`，用户发布/点赞/安装/元数据用 owner/admin 校验。
- **展示元数据**：`package_meta`（owner/category/icon/stats/featured/overrides）与 `package_likes`；分类常量 `src/categories.ts`；种子展示属性 `seeds/catalog.json`。
- **发布 API**：`POST /api/v1/publish/preview`（raw zip → staging + validate）、`POST /api/v1/publish`（应用标题/简介/标签/分类/图标/版本覆盖 → 写 artifact/版本/meta → published）、`PATCH /packages/:name/meta`；下载由 `exportVersionZip` 计 `downloads`，`install` 接口计 `installs`；`toggleLike` 计 `likes`。
- **管理写接口**（imports、connections、runs、test-suites、fix-proposals、audit、bulk export）要求管理员；公开读接口（search/packages/detail/files/export/categories）无需登录；客户端读接口可带 cookie 获取 `liked/isOwner`。
- **前端**：`public/` 重做为 SPA（hash 路由：`#/` 首页、`#/packages` 列表、`#/p/{name}` 详情、`#/publish` 发布、`#/login` 登录、`#/me` 个人中心、`#/workspace` 管理台），无外部 CDN/构建步骤；详情页 README 使用转义后再解析的安全 Markdown 渲染器。
- **环境**：`AGENTHUB_PLATFORM_URL`、`AGENTHUB_PLATFORM_PUBLIC_URL`、`AGENTHUB_AUTH_DISABLED`、`AGENTHUB_COOKIE_SECURE`（见 `.env.example`）。
