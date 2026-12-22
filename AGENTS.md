# AgentHUB — Agent 工作手册

> 你正在接手 **AgentHUB**（`LabTrainingProject/agenthub`）。它不是 pi-web 的源码仓库，而是新建的内部项目：
> Agent 配置包注册中心 + 外部格式入站导入器 + Agent 连接/验证工作台。
> 先读本文件，再读 [docs/00-project-map.md](./docs/00-project-map.md)，然后按任务读 `docs/01`–`04`。

## 接手前必读顺序

1. [README.md](./README.md)：当前状态与命令。
2. [docs/00-project-map.md](./docs/00-project-map.md)：**各项目之间的关联**、数据流、权威文件、禁区。
3. 当前要改的部分：
   - 导入/格式：`docs/02-import-contract.md`
   - Agent WebUI 接入/测试：`docs/03-agent-integration.md`
   - WebUI 对接契约：`docs/05-webui-integration.md`（§9 HTTP MCP/APKG/多身份，§10 官方审核/直装）
   - 生产部署与运维：`docs/07-deployment.md`、`deploy/agenthub.service`
   - 架构/API/数据模型：`docs/01-architecture.md`
   - 计划与下一步：`docs/04-roadmap.md`
4. `docs/decisions/`：已定方向；推翻前先写明理由并新增 ADR。

## 当前状态（2026-12-18，Phase 0–3 MVP + 用户广场 + HTTP MCP/APKG/多身份平台）

- **Phase 0**：项目目录、交接文档、CLI 入站导入第一版。
- **Phase 1**：目录/zip 输入（安全解包）、`claude-plugin` / `agent-skill` / `agents-md` / `mcp-config` / `mcp-registry` / `apm` / `internal-bundle` 适配器、Claude marketplace 本地批量导入（CLI）、确定性 bundle 校验器、非 SemVer 对齐、24+ 测试。
- **Phase 2**：SQLite 存储（`node:sqlite`）、内容寻址制品库、Secret Vault（AES-256-GCM，`AGENTHUB_MASTER_KEY`）、HTTP API（导入/包目录/版本/文件/校验/发布/导出、连接 CRUD/测试、审计）、静态 Web 工作台（`public/`）。
- **Phase 3**：`PiWebConnector`（嵌入通道 MVP）+ `FakeConnector`；Run 编排、归一化事件、SSE 流与取消；Test Spec/断言/测试套件执行；Agent 修复建议与应用新版本；真实 pi-web 尚未验证（用模拟 pi-web HTTP 服务测试）。
- **未实现/待办**：Phase 4（多实例同步/离线镜像、A2A、OCI/签名/SBOM）；pi-web 受限服务凭证/测试工作区；git/URL 远程导入；marketplace 服务端批量 API；完整 RBAC；真实环境部署与闭环验收（见 `docs/07-deployment.md`）。
- **git**：`main` = Phase 0 基线（`eb30d68`）；当前开发分支 `dev`。写操作只在 `agenthub` 本仓库内进行。
- **内置种子包/搜索（2026-12-17 追加）**：`seeds/` 下 8 个内置 bundle（office-presentations/office-spreadsheets/office-documents/pdf-toolkit/skill-creator/web-ui-tester/bundle-reviewer），`startServer` 启动时调用 `hub.seedBuiltins()` 幂等导入并发布；`GET /api/v1/search?q=`（别名 `/api/v1/packages/search`）带权重排序与中文短语兜底；工作台配置包目录接入搜索。详见 `docs/05-webui-integration.md`。
- **面向普通用户的 Agent 广场与平台身份认证（2026-12-18）**：登录改为代理 sandbox-platform `/api/v1/auth/login`（`src/auth/platform-auth.ts`，`agenthub_sid` HttpOnly cookie + SQLite sessions）；首页/分类/搜索/详情/发布/个人中心/管理台重构（`public/`）；普通用户可上传 zip 预览校验后发布（名称官方/他人保护）、发布新版本、编辑展示信息（`package_meta`）、喜欢/收藏、安装计数；下载计数、README 渲染、文件预览；`seeds/catalog.json` 提供种子分类/图标/精选；新增 API：`/auth/config|login|me|logout`、`/categories`、`/publish/preview|publish`、`/packages/:name/meta|like`、`/packages/:name/versions/:version/install`、`/me/packages|likes`。
- **HTTP MCP + share_file + 两类包 + 多身份平台（2026-12-18 追加）**：`POST /mcp`（`src/mcp/server.ts`，`@modelcontextprotocol/sdk`，无状态 JSON response；鉴权支持个人访问令牌 `ahub_...`、平台 API Key+`X-Auth-Provider`、`AGENTHUB_API_TOKEN`）；工具 `agenthub_whoami/search_packages/list_categories/get_package/list_my_packages/validate_bundle/preview_publish/publish_package/update_package_meta/export_bundle`；上传只用 `share_file` 链接（`src/mcp/share-fetch.ts`，`AGENTHUB_SHARE_ORIGINS` 必填白名单、不跟随重定向、不泄露 token）；包类型 `plain`/`apkg`（`package_meta.package_type` + `package_versions.package_type/apkg_meta_json`）：明文 zip 可在 preview 选 `packageType=apkg` 由服务端 `apkg-publisher pack` 加密（`src/apkg/apkg.ts`，`AGENTHUB_APKG_BIN`/`AGENTHUB_APKG_RECIPIENT`/`AGENTHUB_APKG_CUSTOMER`/`AGENTHUB_APKG_TOOL`），也可直接上传 `.apkg`；APKG 版本不存明文、`files/*` 403、详情 `filesWithheld:true`、导出/多包导出只给 `.apkg`；多身份平台（`src/auth/providers.ts`，`AGENTHUB_AUTH_PROVIDERS(_FILE)`，`accounts`+`external_identities`，显式配置 provider 默认 `trustedAdmins:false`，`/auth/link|unlink` 绑定、`/auth/tokens` MCP 令牌；旧单平台= `id:"default"`+trustedAdmins:true，旧数据自动迁移）。详见 `docs/05` §9 / `docs/06` §9。
- **部署拓扑（2026-12-18 用户确认）**：默认一个 WebUI ↔ 一个 AgentHUB 共同部署、复用平台身份（单 provider）；多身份平台/账号绑定为可选兼容；跨 AgentHUB 内容同步后置 Phase 4（`docs/decisions/0004-one-hub-per-webui.md`）。
- **官方已审核（2026-12-19）**：`package_reviews`（按 `package_name+version` 唯一，存 digest/status/reviewer/note）与 `GET /api/v1/reviews`、`POST /api/v1/packages/:name/versions/:version/review`（仅 admin；approved/rejected/revoked）；包级 `reviewed` 仅当最新 published 版本 approved 且 digest 匹配；`GET /api/v1/reviewed/packages[/:name[/export]]` 提供 WebUI 直装/更新 feed（export 带 `X-AgentHub-Version/Digest/Export-Sha256/Package-Type/Reviewed-At`）；内置种子自动 approved（`ensureReviewApproved` 不覆盖撤销）；`seeds/catalog.json` 可 `reviewed:false` 关闭；公开列表/搜索/版本带 `reviewed`，支持 `reviewed=1`；管理台「官方审核」页签。详见 `docs/05` §10、`docs/decisions/0005-official-review-trust.md`。
- **运维与直装联动（2026-12-22，0.3.0）**：reviewed feed/detail 带 `ETag`/`If-None-Match`→304（`sendJsonWithEtag`；详情 `validation.checkedAt` 固定为发布时间保证稳定）；`POST /api/v1/reviewed/packages/:name/install` 与既有 `/install` 接受 `{source, fromVersion}` 并回写安装计数/审计 detail；`GET /api/v1/me/packages` 带 `latestPublishedVersion/reviewStatus/reviewNote/reviewer/reviewedAt/reviewUpdatedAt`；`/health` 带 `version`/`uptimeSeconds`/`time`；管理员 `GET /api/v1/admin/status`；`AGENTHUB_AUDIT_RETENTION_DAYS` 启动清理旧审计（`store.pruneAudit`）；Web 首页 reviewed 区块/个人中心审核进度/详情直装提示；部署说明 `docs/07-deployment.md` + `deploy/agenthub.service`。`.apkg` 目前仅单接收方。
- **测试**：`npm test` 47 项通过；`npm run typecheck` 通过。

## 常用命令

```bash
cd LabTrainingProject/agenthub
npm install
npm run typecheck
npm test
npm run cli -- detect <sourceDir>
npm run cli -- import <sourceDir> --out <outDir> [--dry-run] [--json] [--strict] [--force]
npm run cli -- validate <outDir>
npm run cli -- serve [--port 8791] [--data ./data] [--host 127.0.0.1]

# 环境变量：
#   AGENTHUB_MASTER_KEY=...   连接 API Key 加密主密钥（必填才能保存 Key）
#   AGENTHUB_API_TOKEN=...    保护 /api/v1/*（/health 公开）
#   AGENTHUB_IMPORT_ROOTS=... 允许 HTTP 目录导入的根路径（逗号分隔；默认禁用）
```

- Node 22+；`npm test` 用 `node --experimental-strip-types --test`。
- TS 使用 NodeNext + `allowImportingTsExtensions`，相对导入写 `.ts` 后缀；禁止 `enum`/装饰器等非可擦除语法（沿用 `--experimental-strip-types` 的约束）。
- 运行依赖：`js-yaml`、`jszip`、`@modelcontextprotocol/sdk`、`zod`（MCP 官方 SDK 及其 schema 依赖）。新增依赖前说明理由。
- 改动行为时同步更新 `docs/` 对应契约与 `docs/04-roadmap.md` 状态；新增关键决策加一个 `docs/decisions/000N-*.md`。

## 代码约定

- 导入器永不“静默丢内容”：不能映射的内容进入 `unsupported` / `adapted` / `findings`，并让 `requiresReview` 为真。
- 路径必须先经 `normalizeBundlePath()`；不跟随符号链接（`walkFiles` 跳过并报告）。
- 外部包是**不可信输入**：不执行包内脚本/hooks/扩展，不把密钥写进 bundle 或报告。
- 名称/版本/标签规则对齐 pi-web：`lib/project-config-bundle.ts`、`lib/bundle-package-id.ts`（见 `pi-web-110`）。
- 错误分两类：格式不可导入用 `ImportError`（带 findings）；单个条目不合法用报告 findings + 跳过/标记，不中断整个导入。
- 报告里的路径用 POSIX 相对路径。

## 代码地图（新增）

- `src/importer/`：`directory.ts` 目录门面、`zip.ts` 安全解包、`adapters/` 各格式、`batch.ts` marketplace 结果类型。
- `src/validators/bundle.ts`：确定性校验器；`loadBundleFromDirectory()`、`validateBundleDraft()`。
- `src/storage/store.ts`（SQLite schema + CRUD）、`storage/artifacts.ts`（sha256 内容地址、zip 导出）。
- `src/vault/secrets.ts`：AES-256-GCM；**不要**在日志/响应/测试里打印明文 Key。
- `src/connectors/piweb.ts`：`/api/embed/auth` → `/api/agent/new` (`ensure_session`) → 先订阅 `/events` SSE → `/prompt`；遇到 `extension_ui_request` 按 `uiPolicy` 处理；超时/取消发 `abort`。
- `src/connectors/fake.ts`：测试/演示用；服务须 `allowFakeConnector` 才接受 `kind: "fake"`。
- `src/services/hub.ts`：所有业务编排（导入预览/应用、包版本、连接/密钥、Run/测试/Fix/审计）。HTTP 路由只做参数解析与错误映射。
- `src/server/app.ts`：Node http 路由 + SSE + `public/` 静态文件；`startServer()` 返回 `{url, hub, close}` 并默认 `seedBuiltins()`（`seedBuiltins: false` 可关闭）。
- `seeds/`：内置种子配置包源目录（直接被 `seedBuiltins` 读取）；来源/许可见 `seeds/SOURCES.md`；新增种子只需放一个规范 bundle 目录并确保确定性校验通过。
- WebUI 对接：`docs/05-webui-integration.md`（搜索 API、Agent 平台身份认证、BFF 代理示例、导入步骤、网络拓扑）。
- 身份认证：`src/auth/platform-auth.ts` + `src/auth/providers.ts`；`/api/v1/auth/login`（账号密码）与 `/api/v1/auth/exchange`（平台 API Key→会话，供 WebUI BFF；多 provider 时带 `provider`/`X-Auth-Provider`）；`/auth/identities|link|unlink` 账号绑定；`/auth/tokens` 个人访问令牌；规范账号在 `accounts`/`external_identities`，会话在 `sessions` 表；本地开发免登录用 `AGENTHUB_AUTH_DISABLED=1`（内置管理员 id=-1，**不是**官方 owner 0）。
- 展示元数据：`package_meta`（owner/category/icon/downloads/installs/likes/featured/title/description/tags overrides）、`package_likes` 与 `package_reviews`（官方审核，按版本+digest）；`seeds/catalog.json` 定义种子包的展示属性与是否自动审核。运维：`GET /health`、`GET /api/v1/admin/status`、`AGENTHUB_AUDIT_RETENTION_DAYS`、`docs/07-deployment.md`、`deploy/agenthub.service`。
- 用户发布：`POST /api/v1/publish/preview`（zip 或 .apkg raw，暂存；可带 `packageType=plain|apkg` 与 apkg 打包选项）→ `POST /api/v1/publish`（async；校验通过即 published；名称不可占用官方 `owner_id=0` 或他人包；APKG 包禁止明文导出/预览，只存 `data/apkg-artifacts/`）；旧管理写接口需管理员。
- MCP/APKG：`src/mcp/server.ts`（`POST /mcp`）、`src/mcp/share-fetch.ts`、`src/apkg/apkg.ts`、`src/storage/apkg-artifacts.ts`；`AGENTHUB_SHARE_ORIGINS` 必填才能用 share_file 上传；apkg 只调完整版二进制 `pack`，绝不调用/实现 `seal`/`open`/`identity` 或读私钥。

## 与相邻项目的边界（非常重要）

- **不要从本仓库直接改相邻项目**，除非用户明确要求。它们有独立 git 历史与工作树：
  - `../pi-web-110`（分支 `dev`，当前开发线，干净）：配置包格式与 Agent API 的权威代码；需要改 pi-web 时按用户授权开 worktree/分支，不要在本任务里偶然改动。
  - `../pi-web-0851`（分支 `dev-0.85.1`）：**用户有未提交改动**（`docs/dev/apkg-dev-testing.md`、`docs/dev/commercial-protection.md`、未跟踪的 `agent/dist/stdio-mcp-demo/`、`docs/dev/agent-kickoff.md`、`external-skills/`、`lib/teaching-server.ts`、`lib/teaching.ts`）。**不要清理、stash、checkout 或提交它们**。
  - `../apkg-publisher`（Go，`master`）：`.apkg` 加密工具；工作树当前有未跟踪 `publisher/`（含私钥/测试身份）和 `测试用命令.txt`，不要提交。AgentHUB 只通过 CLI 调用，绝不复制/实现其加解密，也绝不读取发布方私钥。
  - `../../AgentSandbox/sandbox-platform`（Express TS）：平台账号/API Key/容器；其 `.env` 有真实密钥，**不要读取内容、打印或提交**。
  - 其他：`pi/` 是旧 pi 0.85 上游克隆，不是当前 SDK 来源；当前 pi 1.10 依赖在 `pi-web-110/package.json` 与 `node_modules`。
- 顶层 `LabTrainingProject/README.md` 仍多处指向 `pi-web-0851` 的文档；**当前升级后的代码在 `pi-web-110`**。判断实现以所在分支的源码为准，不要只信顶层 README。
- pi-web 开发纪律（若任务涉及 pi-web）：不要跑 `next build` 污染开发树；不要用 `next dev --webpack`；先探测端口 30141 是否已有健康进程；Next 可能自动追加 `AGENTS.md` 的生成块，不要提交无关内容。
- 术语：本项目用 **用户 / 客户**，不要用“学员”。
- 仓库按公开仓库标准处理：不写真实密钥、token、密码、平台 `.env` 值；示例用占位符。

## 外部格式与 pi-web 的已确认事实（2026-12-17）

- 规范声明：`.pi/bundle.json`（pi-web 格式 v3）；库键 `<name>@<version>`；`name` 规则 `^[\w][\w.-]{0,63}$`；字段 `title/description/version/channel/dependencies/tags/whenToUse/installTarget/prompts/configFiles`；导出时盖 `format` 戳，导入剥掉。
- bundle 允许路径：`.pi/**`（排除 `.pi/bundles/**` 等）、`labs/**`（旧）、根 `AGENTS.md`、`readme.md`、v2 `manifest.json` 元数据、`.apkg_runtime` 白名单；凭据文件名永不进包。
- `.pi/mcp.json` 形状：`{ mcpServers: { <name>: { command|url|socket, args?, env?, headers?, transport?, … } } }`；server 名只接受字母数字 `_` `-`；pi-web 目前**不解析** Claude 的 `${CLAUDE_PLUGIN_ROOT}` 等变量 → 导入器只警告，不假装可用。
- `.pi/prompts/*.md` 是斜杠命令模板，`.pi/skills/<name>/SKILL.md` 是技能，`.pi/agents/*.md` 是子智能体 Profile。
- **pi-web 鉴权**：`/api/agent/*` 的 `requireUserIdentity` 接受 Web 会话 Cookie 或 `emba_` 嵌入令牌，**不接受平台 `sk_` 直连**。`POST /api/embed/auth` 可用 `sk_` + `projectId`（项目须绑定启用的嵌入产品且用户是成员；头 `X-Platform-API-Key: sk_...` 或 JSON body `apiKey`）换 `emba_`；嵌入产品默认拒绝 `set_tools` / `fork`，其余 `get_*` 与白名单命令可用。详见 `docs/03-agent-integration.md`。
- **apkg**：`.apkg` v2 明文 header + X25519/HKDF/AES-GCM；AI 代理不接触密钥；`pack`/`seal`/`serve` 仅发布方完整版，客户运行版只有 `open`/`pyopen`/`identity show`。AgentHUB 现在通过服务端完整版二进制只调用 `pack` 生成 `.apkg`（接收方公钥 JSON，不碰私钥），不调用 `open`/`seal`/`identity`；`.apkg` 对 AgentHUB 是不透明密文，只读明文 header。

## 下一步（按 `docs/04-roadmap.md`）

1. **真实 pi-web 验证（最重要）**：在用户提供的测试 VM/pi-web 实例上配置嵌入产品 + 专用项目，验证 `PiWebConnector` 全链路（token 交换、SSE、取消、UI 请求策略），修复与真实事件/响应形状的差异。不要把真实 Key 写入测试或仓库。
2. **pi-web 服务凭证路线**：向用户提出具体 pi-web 改造（scoped service token / 测试工作区准备 / 受控 bundleSelection）；获批后在 pi-web 独立分支/worktree 实施。
3. **Phase 4 / 工程补齐**：git/URL 受控导入、marketplace 服务端批量 API、发布 Skill/发布 Agent 种子包（基于已实现 HTTP MCP）、多实例同步/离线快照、A2A、OCI/签名/SBOM 评估。
4. **安全/运维**：生产部署加固（反向代理/TLS/网络 ACL）、完整 RBAC/用户体系、审计保留/脱敏、限流/指标、大文件/并发边界测试。
5. 保持 `npm run typecheck` + `npm test` 绿色；每个契约变化同步 docs 与 ADR。

## 完成定义（DoD）

- 改代码：`npm run typecheck` + `npm test` 通过；新增/修改的行为有测试；更新相关 docs 与 roadmap。
- 改契约：`docs/02-import-contract.md` / `docs/03-agent-integration.md` 与实现一致，并写 ADR（若改变了既定方向）。
- 报告结果忠实：未实现/未验证的项明确写出，不把草案说成 pi-web 已支持。
