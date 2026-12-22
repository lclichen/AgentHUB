# AgentHUB 路线图与状态

> 更新：2026-12-17。完成后请更新本文件（勾选 + 日期 + 对应提交/测试），不要只改代码。
> 2026-12-17 本次实施：Phase 0–3 MVP 已落地并通过 43 个测试 + `tsc --noEmit`；剩余项见各阶段 unchecked。

## 总览

| 阶段 | 目标 | 状态 |
|---|---|---|
| Phase 0 | 项目立项、交接文档、CLI 入站导入第一版 | **已完成（基线提交 `eb30d68`，main）** |
| Phase 1 | 导入管道补全 + 确定性校验 + 规范 v4 草案 | **完成主体（路径/zip/适配器/校验器）；git/URL 与部分集成项未做** |
| Phase 2 | AgentHUB 服务骨架、目录/版本/检索、连接与凭证库 | **完成 MVP（API/DB/UI/Vault/导出）；apkg 集成与完整 RBAC 未做** |
| Phase 3 | 校验/修复工作流 + 运行测试编排 + 工作台 UI | **完成 MVP（假服务端验证；真实 pi-web 与服务凭证待做）** |
| Phase 4 | 多 AgentHUB 同步/镜像（当前按用户决定后置）、APM 等更多适配、OCI/签名/SBOM（远期） | 未开始 |

## Phase 0 — 立项与第一版导入（2026-12-17，main `eb30d68`）

已完成：

- [x] 新建 `LabTrainingProject/agenthub/` 独立项目目录并纳入 git。
- [x] 交接文档：`README.md`、`AGENTS.md`、`docs/00`–`04`、三个 ADR、`schemas/`。
- [x] CLI `detect` / `import`（`--out` / `--dry-run` / `--force` / `--json` / `--strict` / `--format`）/ `validate`。
- [x] 目录输入的 5 个适配器（Claude Plugin / Agent Skills / AGENTS.md / `.mcp.json` / MCP Registry）。
- [x] ImportReport、`writeBundleDraft`、轻量 `validateBundleDirectory`。
- [x] 12 个测试通过；`npm run typecheck` 通过。

## Phase 1 — 导入与规范

2026-12-17 已完成：

- [x] **zip 输入层**（`src/importer/zip.ts`）：JSZip 解包到临时目录、条目数/单文件/总解压字节上限、路径穿越/重复条目拒绝、Unix symlink 条目扫描拒绝、`__MACOSX`/系统噪声跳过、单层 wrapper 自动剥离（保护 `.pi/` 等根不被误剥）、原始 zip sha256 记入 report.source。CLI `import <zip>` 已支持。
- [x] **Claude marketplace 批量导入**（`src/importer/adapters/marketplace.ts` + CLI `import-marketplace`）：本地相对 source 导入；`plugins[].source` 外部类型（github/git/url/npm/command）报告 skipped 不拉取；根目录逃逸/符号链接逃逸拒绝。
- [x] **APM/OpenAPM 适配器**（`src/importer/adapters/apm.ts`）：解析 `apm.yml`；本地 `skills/` 与 `dependencies.apm[].path` 技能导入；`.mcp.json` / `dependencies.mcp` 映射；`apm.lock.yaml`/`apm-policy.yml` 仅报告不打包；外部 git 依赖标记 unsupported；targets 无 `pi` 时 warning。
- [x] **canonical bundle 再导入**（`internal-bundle.ts`）：识别已有 `.pi/bundle.json` 并保留声明/文件，便于上传 pi-web 现有包做目录/校验/修复。
- [x] **确定性校验器**（`src/validators/bundle.ts`）：声明字段/名称/版本/tags/prompts/configFiles 限制、路径白名单/凭据文件/重复/大小、MCP 配置结构 + Claude 占位符告警、models.json 结构、SKILL.md frontmatter、agents/prompts frontmatter、扩展 package.json；输出结构化 `ValidationIssue[]` 与 summary；`validateBundleDirectory` 包装保持旧 CLI 形状。
- [x] 修正非 SemVer 版本处理（允许非空字符串，与 pi-web 一致）；补齐测试。

Phase 1 尚未完成：

- [ ] **git / URL 远程输入**：需显式白名单/同意与凭据策略（路线图要求）。当前仅目录/zip。设计建议：仅允许 `AGENTHUB_ALLOWED_GIT_HOSTS`，`git clone --depth 1` 到隔离临时目录，固定 commit 摘要，禁止执行包内容。
- [ ] marketplace 的服务端批量 API（CLI 已有；`POST /api/v1/imports` 目前只接单包 zip/目录）。
- [ ] MCP Registry `packages[]` 到 pi-web command/args/env 的安全映射（当前明确只映射 `remotes[]`，packages 报告 unsupported）。
- [ ] `schemas/import-report.schema.json` 与类型/测试自动同步校验；bundle v4 草案正式 schema 测试。
- [ ] 与 `pi-web-110` 导入路径的跨仓库兼容性集成测试（需要授权/测试环境；目前按文档与源码对齐并做本地校验）。
- [ ] 向 pi-web 提正式请求：是否接受 `source` 字段（现忽略）、bundle 根路径变量（替代 `${CLAUDE_PLUGIN_ROOT}`）。

## Phase 2 — AgentHUB 服务与目录

2026-12-17 已完成：

- [x] **服务骨架**（`src/server/app.ts`，Node 内置 http）：`GET /health`、静态工作台（`public/`）、可选 `AGENTHUB_API_TOKEN` Bearer 认证（`/health` 公开）、统一错误映射、JSON/zip body 处理与大小限制。CLI `serve` 已接入。
- [x] **存储**：`node:sqlite`（`src/storage/store.ts`，WAL）表：packages/package_versions/imports/connections/secrets/runs/run_events/test_suites/test_results/fix_proposals/audit_events；内容寻址制品库（`src/storage/artifacts.ts`，sha256 目录、确定 digest、不可变、导出 zip）。
- [x] **导入 API**：`POST /api/v1/imports`（raw zip 上传或允许根目录内的 JSON sourcePath；staging + preview）、`GET /api/v1/imports`、`GET /api/v1/imports/:id`（含实时校验）、`POST .../apply`（`publish`/`replace`、校验失败 422、digest 冲突 409、同 digest 幂等、清理 staging）、`POST .../discard`、`DELETE /api/v1/imports/:id`。
- [x] **包目录/版本 API**：`GET /api/v1/packages?q=&tag=&status=`、`GET /api/v1/packages/:name`、`GET .../versions/:version`（含文件清单+校验）、`GET .../files/*`（inline 预览 ≤2MB）、`POST .../validate`、`POST .../publish`、`POST .../deprecate`、`GET .../export`、`POST /api/v1/exports`（多包 zip + `release.json`）。
- [x] **Connection + Vault**：AES-256-GCM（`src/vault/secrets.ts`，主密钥 `AGENTHUB_MASTER_KEY` 派生的 SHA-256 key、随机 IV）；连接 CRUD/测试 API；响应仅 `hasKey`/`keyHint`；支持换 key/clearApiKey；URL 校验（http/https、无凭据/查询/hash）。
- [x] **审计 + 基础可观测**：审计事件落库（导入、应用、校验、发布、连接、运行、修复、导出），`GET /api/v1/audit`；服务端错误 console 输出。没有指标/追踪端点。
- [x] **Web UI 骨架/工作台**（`public/index.html|app.js|styles.css`）：配置包目录/版本/文件预览/校验/发布/导出/修复建议；导入上传预览/应用/丢弃；连接创建/测试/删除；运行/测试套件/事件流/取消；审计。支持 API Token 输入。
- [x] **安全与限流基础**：导入路径根限制、上传 200MB/JSON 2MB 上限、Run 并发按 connection `limits.maxConcurrentRuns`（默认 1）。

Phase 2 尚未完成：

- [x] `.apkg` 集成：调用 `apkg-publisher pack` 加密导出、读取 `.apkg` 明文头入库（2026-12-18 完成；**绝不**在 Hub 解密 `.apkg`）。
- [ ] 完整 RBAC/用户/审批流（当前只有可选单一 API Token + `x-agenthub-user` actor 调试头；发布/管理权限未分角色）。
- [ ] SSRF 出站网络白名单/内网元数据地址拦截（连接 URL 目前只做语法/协议校验；部署时需配网络隔离）。
- [ ] 运维化：结构化指标/健康详情、审计保留/脱敏策略、限流、备份/恢复、Docker/部署文档。

## Phase 3 — Agent 校验、修复与运行测试

2026-12-17 已完成：

- [x] **Connector 契约 + FakeConnector + 归一化事件**（`src/connectors/types.ts`、`fake.ts`）：`run.status`/`assistant.delta|message`/`tool.call|result`/`ui.request`/`usage`/`run.error`/`run.completed`；Run 状态机（queued/running/succeeded/failed/cancelled/needs-human）。
- [x] **`PiWebConnector` MVP**（`src/connectors/piweb.ts`）：嵌入 token 交换与缓存/401 重换；`POST /api/agent/new` `ensure_session` → 先订阅 `/api/agent/[id]/events`（等待 connected）→ `POST /api/agent/[id]` `prompt`；解析 SSE（delta/message_end/tool/extension_ui_request/prompt_done/agent_settled/prompt_error/session_*）；`extension_ui_request` 策略（deny 默认回 `cancelled:true`；needs-human 标记并中止；auto-approve 仅 confirm/select 有限应答）；超时/取消发 `abort` 并等待发送；流关闭/错误处理。**未处理** `custom` Web Card 的具体响应，仅按 needs-human 标记；`set_tools`/`fork` 不使用（嵌入拒绝）。
- [x] **Run 编排 + SSE**（`src/services/hub.ts`、server）：每 Run 事件落库 + 进程内 EventEmitter；SSE 端点回放已有事件后实时推送并在终态关闭；取消接口中断连接器；`waitForRun`；Run 摘要/错误/会话 id。
- [x] **Test Spec + 断言 + 套件执行**（`src/test-spec.ts`、`src/tests/assertions.ts`、`runner.ts`）：JSON schema 校验、顺序执行用例、断言（output_contains/not_contains/regex、tool_called/not_called、no_error、status）、每 case 结果与 TestResult 落库、suite 汇总 verdict；`POST /api/v1/test-suites`、`POST /api/v1/test-suites/:id/runs`、`GET /api/v1/runs/:id/results`。
- [x] **Agent 修复建议**：`POST /api/v1/packages/:name/versions/:version/fix-proposals`（构造诊断+文件上下文，调用 fix/validate 用途连接，解析 JSON edits、路径限制 ≤50 文件/2MB、重跑校验存 proposal）与 `POST /api/v1/fix-proposals/:id/apply`（校验提案无 error、base digest 防漂移、默认 bump patch、生成新版本 draft/publish、记录审计）。
- [x] **工作台 UI**（Phase 3 部分）：发起 invoke/assistant/runtime-test、创建测试套件、运行列表与事件流（带 token 用 fetch stream，无 token 用 EventSource）、取消、修复建议生成/应用。
- [x] **测试覆盖**：模拟 pi-web HTTP 服务测试 `PiWebConnector`（连接/正常/工具/UI deny/needs-human/错误/取消）、FakeConnector 套件执行、Hub 服务全流程、HTTP API + SSE + 静态页。

Phase 3 尚未完成：

- [ ] **真实 pi-web 实例端到端验证**：需要用户提供测试 VM/URL 与 Key（不要写进仓库），按实际事件字段/响应行为修正；特别验证 `extension_ui_request`、真实 `prompt_done`/`agent_settled` 时序、token 过期重换、SSE 断线重连。
- [ ] **pi-web 受限服务凭证与测试工作区准备**（需用户批准修改 `pi-web-110`）：scoped token / 受控 `bundleSelection` / 临时测试项目 / 工具白名单 / `service:agenthub` 审计；替代对真实用户 `sk_` + 嵌入产品项目的依赖。
- [ ] SSE 事件去重/回放 seq 的客户端严格重连（当前服务端 SSE 回放已实现；UI 断线重连行为还较基础）。
- [ ] Agent 修复的 `custom` UI 响应协议（需按 pi-web `custom_ui_result` 形状设计）与修复运行事件可在 UI 查看（当前修复直接调用连接器，不写入 Run 事件流）。
- [ ] 测试隔离：连接到嵌入项目/沙盒容器的自动准备与清理、运行后产物归档（当前依赖项目预置，测试期间不改项目）。

## 追加：内置种子包与 Agent 搜索（2026-12-17）

- [x] `seeds/` 内置 8 个示例配置包：`office-presentations`（PPT）、`office-spreadsheets`（Excel）、`office-documents`（Word）、`pdf-toolkit`、`skill-creator`、`web-ui-tester`、`bundle-reviewer`；来源为 ZCode 官方插件技能（Apache-2.0/MIT，保留 LICENSE/SOURCE 说明）与 AgentHUB 自建。
- [x] `HubService.seedBuiltins()`：启动时幂等导入并发布种子包（不覆盖已有 `name@version`）；`startServer` 默认自动执行。
- [x] 搜索增强：`GET /api/v1/search?q=&tag=&status=&limit=`（别名 `GET /api/v1/packages/search`），匹配 name/title/tags/skills/whenToUse/description/prompts/source 并加权排序，支持中文短语 bigram 兜底；列表返回 whenToUse/prompts/skills/source/score。
- [x] Web 工作台：配置包目录接入搜索、快捷关键词（PPT/Excel/PDF/Web 测试/配置包检查）与丰富结果卡片。
- [x] `docs/05-webui-integration.md`：WebUI（pi-web）接入 AgentHUB 的拓扑、API、BFF 代理代码示例、下载/导入步骤、安全注意。
- [ ] pi-web 侧真正实现 BFF 代理 + Agents 管理搜索/导入 UI（需用户确认后在 `pi-web-110` 实施）。
- [ ] rocky 真实环境联调（AgentHUB 本地或 VM + SSH 反向隧道/部署）。

## 2026-12-18：普通用户 Agent 广场与平台身份认证

- [x] **平台账号登录**：`POST /api/v1/auth/login` 服务端代理 sandbox-platform `/api/v1/auth/login`，不保存密码；另提供 `POST /api/v1/auth/exchange`（`X-Platform-API-Key`/`Bearer sk_`/body `apiKey` 经平台 `/api/v1/auth/me` 校验后换 `agenthub_sid` 会话，供 WebUI BFF 免密接入）；签发 `agenthub_sid` HttpOnly/SameSite=Lax cookie（7 天，`AGENTHUB_COOKIE_SECURE` 可加 Secure），SQLite `sessions` 表 + 登录限流；`GET /auth/config|me`、`POST /auth/logout`。`AGENTHUB_PLATFORM_URL` 默认 `http://127.0.0.1:3000`；本地免登录仅用 `AGENTHUB_AUTH_DISABLED=1`。
- [x] **消费者化 UI 重做**（`public/index.html|styles.css|app.js`）：首页 Hero + 搜索 + 官方精选/分类/最新上架；Agents包列表（分类、搜索、排序）；详情页（README Markdown 安全渲染、技能/推荐提示、文件懒加载预览、版本历史、下载/安装/喜欢/分享、作者编辑/新版本入口）；发布页（上传/拖拽 zip → 校验报告 → 元数据表单 → 发布）；登录页；个人中心（我的发布/收藏/统计）；管理员“管理台”保留导入/连接/运行/审计。
- [x] **普通用户发布与分享**：`POST /api/v1/publish/preview` 暂存+校验（要求登录）；`POST /api/v1/publish` 修改标题/简介/标签/分类/图标/版本后发布（校验通过直接 published）；包名占用与官方保留（`owner_id=0`）保护；作者可 `PATCH /packages/:name/meta` 更新展示信息、上传新版本；`GET /me/packages`、`GET /me/likes`。
- [x] **互动与统计**：`POST /packages/:name/like`（登录，收藏/取消，`package_likes`）；`POST /packages/:name/versions/:version/install`（登录，返回安装步骤并计安装数）；下载 zip 计下载数；分类 `/api/v1/categories`；搜索/列表返回 icon/category/owner/official/featured/downloads/installs/likes/tags/whenToUse/prompts/skills。
- [x] **种子展示元数据**：`seeds/catalog.json` 指定分类/图标/精选；启动 `seedBuiltins` 同步到 `package_meta`（不覆盖用户包）。
- [x] **测试**：`test/auth-publish.test.ts` 用模拟平台服务覆盖登录/错误密码/权限、发布/新版本/名称保护、喜欢/收藏、安装/下载统计、meta 更新、管理员访问、登出；共 43 测试通过。
- [x] 真实平台登录已在本机用 rocky 平台账号验证成功（通过 SSH 隧道连接 `<platform>/api/v1/auth/*`），AgentHUB 首页/详情页/登录页已在浏览器中走查。
- [ ] 真实平台上的普通用户注册流程页面跳转（当前仅展示链接到平台首页）；平台侧“退出同时吊销平台 token”未做（只清本地会话）。
- [ ] pi-web 侧内置 AgentHUB 搜索/发布入口（仍需在 pi-web 实施 BFF/UI）。
- [ ] 发布链路下一步（设计见 `docs/06-mcp-and-apkg-publishing.md`）：AgentHUB MCP server（stdio→HTTP）、`agenthub-publisher` 发布 Skill/Agent、apkg release 管理员接口（调用 apkg-publisher serve，不暴露私钥）。

## 2026-12-18 追加：HTTP MCP、share_file、两类 Agents 包、服务端 APKG 与多身份平台

- [x] **多身份平台**（`src/auth/providers.ts`、`storage/store.ts`）：`AGENTHUB_AUTH_PROVIDERS(_FILE)` provider registry；`accounts` + `external_identities` 规范账号（不同平台相同数字 id 隔离）；显式多 provider `trustedAdmins` 默认 false（旧单平台 `default` 保持 true）；login/exchange 支持 `provider`/`X-Auth-Provider`；`/auth/identities|link|unlink` 绑定/解绑；`/auth/tokens` 个人访问令牌（`ahub_`，只存 hash，支持 Bearer 访问 API）；旧数据自动迁移。
- [x] **两类 Agents 包**（`plain` / `apkg`）：包与版本带 `packageType`，同包类型锁定；明文 zip 可选 `packageType=apkg` 由服务端 `apkg-publisher pack` 加密，或直接上传 `.apkg`（仅读明文头）；APKG 版本不存明文、不提供文件预览（403 `encrypted_package`）、详情 `filesWithheld`、单包/多包/MCP 导出只给 `.apkg`；`data/apkg-artifacts/<sha256>.apkg` 不透明存储；`AGENTHUB_APKG_BIN/RECIPIENT/CUSTOMER/TOOL/TIMEOUT_MS`；`GET /api/v1/capabilities`。
- [x] **HTTP MCP**（`src/mcp/server.ts`，`@modelcontextprotocol/sdk`）：`POST /mcp` 无状态 Streamable HTTP + JSON response；Bearer `ahub_` / 平台 `sk_`+`X-Auth-Provider` / `AGENTHUB_API_TOKEN`；10 个工具（whoami/search/list/get/validate/preview/publish/update meta/export/list mine）；错误结构化。
- [x] **share_file 上传**（`src/mcp/share-fetch.ts`）：只接受 `AGENTHUB_SHARE_ORIGINS` 白名单 origin 下的 `/api/share/<token>`，不跟随重定向、20s/200MB、错误不泄露 token；MCP 工具不接受 base64/本地路径。
- [x] **Web UI**：登录页多身份平台选择；发布页包类型选择 + APKG 选项 + .apkg 上传/预览提示；详情页加密包展示/隐藏文件并下载 `.apkg`；个人中心身份绑定与 MCP 令牌管理。
- [x] **测试**：`test/multi-provider.test.ts`（多平台隔离/信任/绑定/令牌）、`test/mcp-apkg.test.ts`（MCP 工具/share_file 安全/pack-on-publish/直接 .apkg/禁明文导出/类型锁定）；共 45 测试 + typecheck 通过。
- [x] 拓扑决策：默认一个 WebUI ↔ 一个 AgentHUB 共同部署复用平台身份；多身份平台保留为可选；多 AgentHUB 内容同步后置 Phase 4（ADR `docs/decisions/0004-one-hub-per-webui.md`）；单平台部署下个人中心隐藏多平台绑定表单。
- [x] 内置发布助手种子包 `seeds/agenthub-publisher/`（`agenthub-publish` SKILL.md：share_file → 工具校验/预览 → 用户确认 → 发布/加密包说明；种子共 8 个）。
- [ ] WebUI 侧 BFF 自动注入 MCP 凭据尚未做；服务端 apkg-publisher 二进制已用临时身份实测 `pack`+`open` 往返一次，生产部署联调待做。

## 2026-12-19 追加：官方已审核标记与 reviewed 直装/更新 feed

- [x] **审核模型**：`package_reviews`（唯一 `package_name+version`，digest/status/reviewer/note/时间）；支持 `approved` / `rejected` / `revoked`；版本 digest 变化自动失效；包级 `reviewed` 要求最新 published 版本 approved 且 digest 匹配（发布新版本后需重新审核）。
- [x] **管理 API/UI**：`GET /api/v1/reviews`、`POST /api/v1/packages/:name/versions/:version/review`（仅管理员，审计 `package.review.*`）；管理台「官方审核」页签；卡片/详情/版本徽标与列表筛选 `reviewed=1`。
- [x] **WebUI 直装/更新 feed**：`GET /api/v1/reviewed/packages`、`/api/v1/reviewed/packages/:name`、`/api/v1/reviewed/packages/:name/export`（只提供最新已审核版本，plain `.zip` / apkg `.apkg`，带版本/摘要/导出 sha256/类型/审核时间响应头）；内置种子自动审核（可通过 catalog `reviewed:false` 关闭）。
- [x] **修复**：`latestVersion()` 版本排序取反导致多版本包 latestVersion 选中最旧版本的问题（评论/已审核 feed 依赖最新版本）。
- [x] **测试**：`test/reviews.test.ts`（种子自动审核、发布默认未审核、作者不可自审、管理员通过/拒绝/撤销/再通过、v2 发布退审、直装导出/头/摘要、APKG 不透明审核导出、审计）；共 46 测试 + typecheck 通过。
- [ ] **pi-web 侧直装/更新**：按 `docs/05` §10 的 feed/export 契约实现 BFF/UI（无需管理员预先上传模板库），仍经过 pi-web 导入闸门与项目信任；本仓库未改 pi-web。

## 2026-12-22 追加：直装联动、作者审核进度、运维与部署文档（0.3.0）

- [x] **reviewed feed ETag**：`GET /api/v1/reviewed/packages` 与 `/api/v1/reviewed/packages/:name` 返回 ETag + `Cache-Control: private, no-cache` + `Vary: Authorization, Cookie`，支持 `If-None-Match` → 304；详情 validation.checkedAt 固定为版本发布时间保持响应稳定。
- [x] **直装/更新计数回写**：`POST /api/v1/reviewed/packages/:name/install`（可选 `{source, fromVersion}`；需登录/令牌）；既有 `/api/v1/packages/:name/versions/:version/install` 接受可选 body；返回 version/digest/reviewed/reviewedAt 并记录审计 detail。WebUI 侧可在直装/更新完成后调用（仍需 pi-web 侧接线）。
- [x] **作者中心**：`GET /api/v1/me/packages` 增加 `latestPublishedVersion/reviewStatus/reviewNote/reviewer/reviewedAt/reviewUpdatedAt`；个人中心「最新版本审核进度」展示审核状态与备注；首页新增「官方已审核 · 可直接安装」区块；详情页已审核版本提示可在 pi-web 直装/更新。
- [x] **运维/安全基础**：`/health` 增加 version/uptimeSeconds/time；新增管理员 `GET /api/v1/admin/status`；`AGENTHUB_AUDIT_RETENTION_DAYS` 启动清理过期审计；新增 `docs/07-deployment.md`（同机拓扑、systemd、APKG 单接收方运营、备份恢复、升级、WebUI 对接清单）与 `deploy/agenthub.service`；版本号升至 `0.3.0`。
- [x] **测试**：`test/ops.test.ts`（health/admin status/审计保留清理）+ `test/reviews.test.ts` 扩展（ETag 304、reviewed install 计数/审计、作者审核字段）；共 47 测试 + typecheck 通过。
- [ ] **真实环境部署与闭环验收**：按 `docs/07-deployment.md` 部署到 rocky（同机 AgentHUB + 正式单接收方 APKG 公钥/运行版 + pi-web 配置）；WebUI 直装计数回写与 `pi-web-agenthub` 未提交更新待 pi-web 侧接线/提交部署。`.apkg` 用户明确当前只做单接收方，多接收方不做。

## Phase 4 — 远期（未开始）

- [ ] 多 AgentHUB 实例同步/镜像与离线快照（2026-12-18 用户确认：后续 WebUI 与 AgentHUB 一一对应共同部署，跨 AgentHUB 内容同步以后再设计；只同步已发布版本/元数据，`.apkg` 不透明复制不解密，不同步 SQLite 数据目录/草稿/会话/审计）。
- [ ] A2A 连接器（AgentCard `/.well-known/agent-card.json`）与目录元数据输入；OASF 兼容探索。
- [ ] OCI 制品后端 / 签名（cosign/Sigstore）/ SBOM（CycloneDX/SPDX）/ 溯源（SLSA）评估。
- [ ] Upstream 兼容检查：定期对照 Claude Plugin / Agent Skills / MCP Registry / APM 规范变化。

## 本次验证记录（2026-12-17）

- `npm run typecheck`：通过。
- `npm test`：43 个测试全过（Phase 0 原有测试 + Phase 1 导入/校验 + Phase 2/3 连接器/服务/HTTP/断言/CLI zip）。
- 模拟 pi-web HTTP 服务覆盖了 `PiWebConnector` 的 token 交换、SSE、prompt、tool、UI 策略、错误与 cancel。
- **没有**连接真实 pi-web 实例或真实平台 API Key；没有修改 `pi-web-110`/`pi-web-0851`/`apkg-publisher`/`sandbox-platform` 等兄弟仓库。
- git：`main` = Phase 0 基线 `eb30d68`；`dev` 分支包含本次 Phase 1–3 实施提交。

## 接手指引（按角色）

- **只改导入器**：先读 `docs/02-import-contract.md`，在 `src/importer/adapters/` 加 adapter + 映射测试 + 报告代码；更新 contract 与本路线图。
- **只改服务/目录**：先读 `docs/01-architecture.md` 与 `docs/00-project-map.md`；业务编排集中在 `src/services/hub.ts`，HTTP 层只做参数/错误映射；先写契约测试。
- **只改 Agent 连接**：先读 `docs/03-agent-integration.md` 和 ADR 0003；用 `FakeConnector`/模拟 pi-web 测试新逻辑；需要改 pi-web 时先向用户确认范围并在其独立分支/worktree 修改。
- **需要动 pi-web/apkg-publisher/sandbox-platform**：先向用户确认范围；遵守其 `AGENTS.md`/文档与工作树约束，不要从 agenthub 顺带提交其他仓库。
