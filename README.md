# AgentHUB

内部 **Agent 配置包枢纽 + Agent 接入验证工作台**。

> 状态：**面向普通用户的 Agent 广场 + HTTP MCP 发布链路（2026-12-18）**：默认部署为**一个 WebUI ↔ 一个 AgentHUB（共同部署、复用该 WebUI 的平台身份）**，单/多独立身份平台登录与账号绑定为可选兼容；跨 AgentHUB 内容同步后置 Phase 4；支持浏览/搜索/下载/安装/收藏 Agents 包；用户可发布普通明文 zip 或加密 APKG 包（服务端封装 `apkg-publisher`，加密包禁止明文导出）；HTTP MCP（`POST /mcp`）通过内置 `share_file` 链接校验/预览/发布；同时保留 Phase 1–3 的导入/连接/运行/测试/修复/审计管理台。Phase 4 与“pi-web 受限服务凭证”仍未实施，详见 [docs/04-roadmap.md](./docs/04-roadmap.md)。
> 接手开发前请先读 [AGENTS.md](./AGENTS.md) 和 [docs/00-project-map.md](./docs/00-project-map.md)。

## 定位

AgentHUB 站在三个已有项目之间：

| 方向 | 对接对象 | 作用 |
|---|---|---|
| 配置包格式与运行时 | `pi-web-110`（当前 `dev`） | 产出 `.pi/bundle.json` + `.pi/**` 规范的配置包；通过 pi-web 的 Agent API 运行测试 |
| 加密分发 | `apkg-publisher` | 需要加密/许可时调用它的 CLI，不在 AgentHUB 重写 `.apkg` 密码学 |
| 平台身份与沙盒 | `sandbox-platform` | 平台 API Key（`sk_...`）身份校验；需要时把运行测试放进沙盒容器 |

AgentHUB 自身承担：

1. **规范与目录**：配置包版本、用途说明、依赖、检索、多包导出；
2. **外部格式入站导入**：把 Claude Code Plugin / Agent Skills / AGENTS.md / MCP 配置 / APM 规范化成我们的格式；
3. **Agent 接入与验证**：登记 Agent WebUI 的 URL + API Key，调用其中的 Agent 做用户辅助、插件格式检查/修正、运行测试与直接调用。

## 当前已实现（2026-12-17）

- **入站导入 CLI / 管道**
  - 目录与 zip 输入（安全解包、路径/大小/条目限制、wrapper 自动剥离、symlink 条目拒绝）
  - `claude-plugin`、`agent-skill`、`agents-md`、`mcp-config`、`mcp-registry`、`apm`、`internal-bundle`
  - Claude marketplace 批量导入（仅本地相对 source；外部 github/git/url/npm/command 报告为 skipped）
  - 确定性校验器（bundle 声明/路径/凭据/MCP/models/SKILL/agents/prompts/扩展 package.json）
- **HTTP 服务（Node 内置 http + `node:sqlite` + 内容寻址制品库）**
  - 导入预览/应用/丢弃、包目录/版本/文件/校验/发布/弃用、单包与多包导出
  - Connection CRUD + AES-256-GCM 凭证库（`AGENTHUB_MASTER_KEY`）+ 测试连接
  - Run 创建/查询/取消、SSE 事件流、Test Suite + Test Result
  - 确定性校验 + Agent 修复建议/应用为新版本；审计日志
- **Agent 连接**
  - `PiWebConnector`（MVP 走 pi-web 嵌入通道：`/api/embed/auth` → `ensure_session` → SSE → `prompt`/`abort`）
  - `FakeConnector`（测试/离线演示）
  - 归一化事件、UI 请求策略（deny / needs-human / 有限 auto-approve）、超时/取消、SSE 重连基础
- **Web 工作台**（`public/`：原生 HTML/CSS/JS，无构建步骤）
  - 配置包目录/详情/文件预览/校验/发布/导出/修复建议
  - 导入上传与预览、连接管理、运行与测试套件、事件日志、审计
- **运维与直装联动完善（2026-12-22，0.3.0）**：reviewed feed/detail 支持 `ETag` + `If-None-Match` 304；新增 `POST /api/v1/reviewed/packages/:name/install` 回写直装/更新计数（支持 `source`/`fromVersion` 审计字段），既有 `/install` 也接受可选 body；`/api/v1/me/packages` 返回审核状态/备注供作者中心展示；`/health` 增加版本/运行时长，新增管理员 `GET /api/v1/admin/status`；`AGENTHUB_AUDIT_RETENTION_DAYS` 启动清理旧审计；Web 首页新增「官方已审核 · 可直接安装」区块、个人中心审核进度与详情直装提示；新增 `docs/07-deployment.md` 与 `deploy/agenthub.service` 部署/APKG 单接收方运维说明。`.apkg` 当前只支持单接收方。
- **官方已审核标记与 WebUI 直装/更新 feed（2026-12-19）**：`package_reviews` 按版本 sha256 摘要绑定审核（approved/rejected/revoked），仅最新已发布版本通过审核的包才带 `reviewed:true` 与「✓ 官方已审核」标记；管理员可在管理台「官方审核」通过/拒绝/撤销并写备注；内置种子包自动审核（可配置关闭）；新增 `/api/v1/reviews`、`POST /api/v1/packages/:name/versions/:version/review`、`GET /api/v1/reviewed/packages[/:name[/export]]` 直装/更新 feed（只给已审核版本，导出带版本/摘要/导出校验头）；列表/搜索支持 `reviewed=1`，卡片/详情/版本列表展示徽标。WebUI 侧直装/更新实现仍需 pi-web 对接。详见 `docs/05-webui-integration.md` §10 与 `docs/decisions/0005-official-review-trust.md`。
- **HTTP MCP + share_file 发布 + 两类 Agents 包 + 多身份平台（2026-12-18 追加）**：`POST /mcp`（官方 MCP SDK，Streamable HTTP 无状态）提供 10 个 `agenthub_*` 工具（搜索/详情/校验/预览/发布/改展示/导出/身份）；上传只用 pi-web `share_file` 生成的 `/api/share/<token>`（`AGENTHUB_SHARE_ORIGINS` 白名单、不跟随重定向、不泄露 token）；包分 `plain`（明文 zip）与 `apkg`（加密 APKG）两类：明文 zip 选 `packageType=apkg` 时由服务端完整版 `apkg-publisher pack` 加密（`AGENTHUB_APKG_BIN` + `AGENTHUB_APKG_RECIPIENT`，不碰私钥），也可直接上传 `.apkg`；APKG 包只存密文、不提供文件预览/明文导出，导出与多包导出只给 `.apkg`；多身份平台通过 `AGENTHUB_AUTH_PROVIDERS(_FILE)` 配置，`accounts`+`external_identities` 规范账号隔离归属、`trustedAdmins` 控制管理员信任、`/auth/link|unlink` 支持绑定同一人的多个平台账号、`/auth/tokens` 签发 MCP 个人访问令牌（只存 hash）。详见 `docs/05-webui-integration.md` §9 与 `docs/06-mcp-and-apkg-publishing.md` §9。
- **普通用户广场与平台身份认证**：`POST /api/v1/auth/login` 服务端代理 Agent 平台（sandbox-platform）登录，`POST /api/v1/auth/exchange` 支持用平台 API Key（`sk_...`）直接换 AgentHUB 会话（供 WebUI BFF 免密接入），签发 HttpOnly 会话 cookie；首页/Agents包分类/搜索/详情、README 渲染、文件预览、下载统计、一键安装指引、喜欢/收藏；登录用户上传 zip 预览校验后发布、更新版本、编辑展示信息（名称占用与官方保留校验）；管理台保留连接/运行/测试/审计。
- **内置种子配置包与搜索**：启动时自动从 `seeds/` 导入 8 个内置 Agent 配置包（PPT/Excel/Word/PDF 来自 ZCode 官方技能，另有 skill-creator、web-ui-tester、bundle-reviewer）；`GET /api/v1/search?q=...` 支持中英文排序检索（同时别名 `/api/v1/packages/search`），工作台带快捷搜索。
- 47 个测试 + `tsc --noEmit` 通过；`main` 为 Phase 0 基线提交，`dev` 为当前开发分支。

**尚未实现 / 明确限制**：

- Phase 4：多 AgentHUB 同步/离线镜像（当前按用户决定后置）、A2A 连接器、OCI/签名/SBOM。
- pi-web 侧受限服务凭证与测试工作区准备（需要用户批准修改 pi-web；当前用嵌入通道）。
- git/URL 远程导入（当前仅目录与 zip）；marketplace 的服务端批量 API（CLI 已有）；发布 Skill/发布 Agent 种子包（MCP 工具已就绪）；stdio MCP（按用户要求先做 HTTP）；完整 RBAC/多租户（当前按身份平台+`trustedAdmins`+可选服务 Token）。
- 未对真实 pi-web 实例做端到端验证（连接器用模拟 pi-web HTTP 服务测试）；真实环境需用户提供测试 VM/URL 与 Key。

## 快速开始

```bash
cd agenthub
npm install
npm run typecheck
npm test

# 导入（目录或 zip）
npm run cli -- import <sourceDir|source.zip> --out <outDir> --json
npm run cli -- import-marketplace <sourceDir> --out <outDir> --json
npm run cli -- validate <outDir>

# 启动 AgentHUB 服务 + Agent 广场（默认 http://127.0.0.1:8791）
# 默认使用 http://127.0.0.1:3000 的 Agent 平台做账号认证；平台不在本机时配置 AGENTHUB_PLATFORM_URL
AGENTHUB_MASTER_KEY="至少8位的随机串" AGENTHUB_PLATFORM_URL="http://127.0.0.1:3000" npm run serve
# 本地只看界面可临时跳过登录（生产不要用）：
#   AGENTHUB_AUTH_DISABLED=1 npm run serve
# 其它环境变量见 .env.example（AGENTHUB_AUTH_PROVIDERS_FILE / AGENTHUB_SHARE_ORIGINS /
#   AGENTHUB_APKG_BIN / AGENTHUB_APKG_RECIPIENT / AGENTHUB_APKG_CUSTOMER /
#   AGENTHUB_API_TOKEN / AGENTHUB_PLATFORM_PUBLIC_URL / AGENTHUB_IMPORT_ROOTS 等）
```

注意：

- Node ≥ 22.19（`--experimental-strip-types`、`node:sqlite`）。
- 连接 API Key 只在服务端加密存储（`AGENTHUB_MASTER_KEY`，至少 8 字符；请使用高强度随机值）；API 响应只返回 `hasKey`/`keyHint`。
- `/health` 无需 token；配置 `AGENTHUB_API_TOKEN` 后所有 `/api/v1/*` 需要 `Authorization: Bearer <token>` 或已登录会话。生产部署请置于可信网络/反向代理后。
- 登录使用 Agent 平台账号：AgentHUB 不保存密码，登录成功后签发 `agenthub_sid` HttpOnly 会话 cookie（默认 7 天）。平台地址默认 `http://127.0.0.1:3000`（sandbox-platform），用 `AGENTHUB_PLATFORM_URL` 覆盖；`AGENTHUB_PLATFORM_PUBLIC_URL` 用于登录页“注册账号”链接。
- 输出 bundle 的 `.pi/bundle.json` 中 `source` 字段是 AgentHUB 草案字段；pi-web 当前格式 v3 只读取已知字段并忽略未知字段。

## 文档索引

| 文档 | 内容 |
|---|---|
| [AGENTS.md](./AGENTS.md) | 给后续 Agent 的工作手册：先读什么、命令、约定、边界、下一步 |
| [docs/00-project-map.md](./docs/00-project-map.md) | **各项目之间的关联**：pi-web / apkg-publisher / sandbox-platform 等，数据流、权威来源、陷阱 |
| [docs/01-architecture.md](./docs/01-architecture.md) | AgentHUB 架构、模块、数据模型、API 与安全模型 |
| [docs/02-import-contract.md](./docs/02-import-contract.md) | 外部格式 → 内部格式映射、ImportReport、路径规则与已知缺口 |
| [docs/03-agent-integration.md](./docs/03-agent-integration.md) | 接入 Agent WebUI：连接模型、pi-web 鉴权/调用流程、测试工作流与安全边界 |
| [docs/04-roadmap.md](./docs/04-roadmap.md) | 阶段计划、完成状态、剩余任务 |
| [docs/05-webui-integration.md](./docs/05-webui-integration.md) | **WebUI（pi-web）接入 AgentHUB 的说明**：拓扑、认证/权限、搜索与发布 API、BFF 代理示例、导入步骤与安全注意 |
| [docs/06-mcp-and-apkg-publishing.md](./docs/06-mcp-and-apkg-publishing.md) | **HTTP MCP + share_file + 两类 Agents 包 + apkg 融合**：最初提案 + 文末「已实现方案」 |
| [docs/decisions/](./docs/decisions/) | 架构决策记录（ADR）与后续决策记录 |
| [schemas/](./schemas/) | 雏形 JSON Schema（v4 草案、ImportReport、test spec） |

## 目录结构

```text
agenthub/
  AGENTS.md / README.md
  public/                    工作台静态页面（index.html / app.js / styles.css）
  docs/                      设计、契约、项目地图、路线图、ADR、WebUI 接入说明
  schemas/                   JSON Schema 草案
  src/
    cli.ts                   CLI 入口（import / marketplace / validate / serve）
    validate.ts              兼容包装：确定性 bundle 校验
    errors.ts                ServiceError
    test-spec.ts             测试规格类型与校验
    importer/                目录/zip/外部格式适配器、ImportReport、writer
    validators/bundle.ts     确定性 bundle 校验器
    storage/store.ts         SQLite 存储（node:sqlite）
    storage/artifacts.ts     内容寻址制品库与 deterministic digest
    vault/secrets.ts         AES-256-GCM 连接密钥库
    connectors/              AgentConnector、PiWebConnector、FakeConnector
    tests/                   断言引擎、测试套件执行器
    services/hub.ts          业务编排（导入/包/连接/运行/测试/修复/审计）
    auth/providers.ts        多身份平台 registry（trustedAdmins）
    auth/platform-auth.ts    身份平台 HTTP 客户端（登录/API Key 校验）
    apkg/apkg.ts             APKG2 明文头解析、选项校验、服务端 apkg-publisher pack 子进程
    storage/apkg-artifacts.ts 不透明 .apkg 密文制品库
    mcp/server.ts            HTTP MCP（/mcp）工具与鉴权
    mcp/share-fetch.ts       share_file URL 白名单/防 SSRF 拉取
    server/app.ts            HTTP API + SSE + 静态工作台服务
  seeds/                     内置种子配置包（8 个，含 ZCode 官方 Office/PDF 技能、自建检查助手与 AgentHUB 发布助手）
  src/auth/                  身份平台登录代理 + 多平台 registry（sandbox-platform /api/v1/auth/*）
  src/apkg/                  APKG 头部解析、apkg-publisher 服务端打包封装
  src/categories.ts          应用分类与自动归类
  test/                      node:test 测试（45 个）
```

## 相关项目（相对路径）

- `../pi-web-110`：当前 `dev` 分支（pi 1.10）——配置包格式与 Agent API 的权威实现。
- `../pi-web-0851`：`dev-0.85.1` 生产/维护分支；**有用户未提交改动，不要清理或覆盖**。
- `../apkg-publisher`：Go 发布器（pack/open/seal/serve/identity）；`.apkg` 加解密与硬化。
- `../../AgentSandbox/sandbox-platform`：平台账号、API Key、容器与工作区 API。

详见 [docs/00-project-map.md](./docs/00-project-map.md)。
