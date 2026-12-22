# 项目地图与关联（AgentHUB 视角）

> 编写：2026-12-17。**这是给后续 Agent 的导航图**；项目在演进，凡是涉及“某字段/某接口现在长什么样”，先在对应项目的源码里核对，再更新本文件。
>
> 基准目录：`D:\MyCourses\26Q3\LabTrainingProject`（下称 `LabTrainingProject/`）。除特别注明外，相对路径都相对它。

## 1. 一句话关系

- **AgentHUB**：面向用户的 Agents 包广场 + HTTP MCP 发布服务（含官方已审核标记与 reviewed 直装/更新 feed；`POST /mcp`、`share_file` 拉取、`plain`/`apkg` 两类包；默认一个 WebUI ↔ 一个 AgentHUB 共同部署并复用平台身份，多身份平台为可选兼容，跨 AgentHUB 同步后置），同时管理外部格式导入、连接 Agent WebUI 做检查/修复/运行测试的**控制面**。
- **pi-web**：Agent 运行时 + WebUI + 配置包消费方；AgentHUB 产出的包最终由 pi-web 的模板库/项目槽位加载，AgentHUB 调用的 Agent 也主要运行在 pi-web 上。
- **apkg-publisher**：把明文配置包加密/硬化/封装的发布工具；AgentHUB 不重写其密码学，服务端只以固定参数调用完整版二进制 `pack`（需要 `AGENTHUB_APKG_BIN` + 公钥 `AGENTHUB_APKG_RECIPIENT`），不调用 `seal/open/identity`、绝不读私钥；直接上传的 `.apkg` 只读明文 header。
- **sandbox-platform**：平台账号/API Key/容器/工作区服务；为 pi-web 登录与 API Key 提供身份，也可为 AgentHUB 的测试运行提供隔离容器。

```text
外部格式（Claude Plugin / Skills / AGENTS.md / MCP / APM…）
                     │
                     ▼
              ┌──────────────┐   明文 canonical bundle     ┌─────────────────┐
              │  AgentHUB    │ ──────────────────────────▶ │   pi-web-110    │
              │  import/目录 │   .pi/bundle.json + .pi/**  │ 模板库/项目槽位 │
              └──────┬───────┘                              │ Agent runtime   │
                     │ 可选打包                              └────────▲────────┘
                     ▼                                               │ URL + API Key
              ┌─────────────────┐    pack / seal / open（CLI）        │ /api/embed/auth
              │  apkg-publisher │ ◀───────────────────────────────────┤ /api/agent/*
              │  .apkg 加密分发 │                                     │ SSE /events
              └─────────────────┘                              ┌──────┴──────────┐
                     │ 平台身份 sk_ / 容器（可选）              │ AgentHUB 连接器  │
                     ▼                                         └─────────────────┘
              ┌──────────────────────┐
              │  sandbox-platform    │  /api/v1/auth/*、/api/v1/containers、/api/v1/auth/api-keys
              └──────────────────────┘
```

## 2. 相关项目一览

| 项目目录 | 角色 | 当前分支 / 状态（2026-12-17 观察） | 与 AgentHUB 的关系 |
|---|---|---|---|
| `agenthub/`（本目录） | AgentHUB 控制面：规范、导入、注册、Agent 接入与验证 | git 仓库：`main` Phase 0 基线 `eb30d68`，`dev` 开发分支（Phase 1–3 MVP + 用户广场/平台认证，2026-12-18） | 本仓库 |
| `pi-web-110/` | 当前开发线的 pi-web（pi 1.10.0 依赖：`@earendil-works/*` 1.10.0） | 分支 `dev`，HEAD `1c4e5012`，工作树干净 | **配置包格式、Agent API/SSE、鉴权的权威实现**；AgentHUB 的主要调用目标与产出消费方 |
| `pi-web-0851/` | 旧版/生产维护线（pi 0.85.1，Next 16.3.5） | 分支 `dev-0.85.1`，HEAD `9e0c9f1b`；**有用户未提交改动** | 历史/维护参考；**不要动它的工作树**。大量现有平台功能与文档在此，需与 `pi-web-110` 对照 |
| `apkg-publisher/` | Go CLI + WebUI：加密配置包 `.apkg` 打包/解密/硬化/许可 | 分支 `master`，HEAD `332e116`；未跟踪 `publisher/`（身份/密钥，勿提交）与 `测试用命令.txt` | AgentHUB 可选调用 `pack`/`open`；`.apkg` 格式与 key 管理以它为准 |
| `../../AgentSandbox/sandbox-platform/` | 平台控制面（Express + TS）：账号、API Key、容器、workspace、配额、PTY、工具 API | 分支/提交请自查；工作树当前干净；`.env` 含真实密钥 | 平台 `sk_` API Key 的签发/校验方；未来 AgentHUB 的登录/服务身份与测试沙盒来源 |
| `../amedac-agent-sdks/` | Python/TypeScript Agent SDK | `main` `acfa011` | 未来的外部调用客户端/测试脚本可能复用；当前与 AgentHUB Phase 0 无代码依赖 |
| `../e2e_playwright/` | pi-web 浏览器端 E2E | `master` `4f3eb76` | 未来 AgentHUB UI 的测试模式参考；当前无直接依赖 |
| `../pi/` | pi SDK 的旧上游克隆（v0.85.1） | `d981de1229` | **不是当前 SDK 来源**；勿据此判断 pi 1.10 行为 |
| `../pi-web/` | 旧版本 pi-web 工作副本 | `main` | 历史，不作为当前源码 |
| `../README.md` | LabTrainingProject 总览 | 仍主要指向 `pi-web-0851` 文档与“主仓库” | 有用但**可能滞后**；当前升级后的 `dev` 在 `pi-web-110` |

> 命名提醒：平台文档里常常把 pi-web 的主检出叫 `pi-web-0851`；在 2026-12 升级到 pi 1.10 后，**新代码在 `pi-web-110`（分支 `dev`）**。做任何格式/接口核对时先确认你看的是哪个目录、哪个分支。

## 3. 各关联的详细说明

### 3.1 AgentHUB ↔ pi-web：配置包格式与消费链路

**权威来源（以 `pi-web-110` 为准）：**

| 关注点 | 文件 / 文档 |
|---|---|
| 包声明与导入/导出规则 | `pi-web-110/docs/dev/config-sharing.md` §1、§2、§12；`pi-web-110/lib/project-config-bundle.ts` |
| 包身份与名称清洗 | `pi-web-110/lib/bundle-package-id.ts`（`sanitizeBundlePackageName`、`deriveBundlePackageName`） |
| 版本排序 | `pi-web-110/lib/bundle-semver.ts` |
| 模板库 `<name>@<version>` | `pi-web-110/lib/config-bundles-store.ts`、`app/api/bundles/route.ts` |
| 槽位安装/账本 | `pi-web-110/lib/project-bundles.ts`、`docs/dev/config-sharing.md` §3 |
| `.pi/mcp.json` / `.pi/models.json` 校验 | `pi-web-110/lib/bundle-config-schema.ts` |
| 管理员可配置文件 `configFiles` | `pi-web-110/docs/dev/config-sharing.md` §12.2、`app/api/bundles/[name]/config/route.ts` |
| 多包装配/发现/会话差分 | `pi-web-110/docs/dev/multi-bundle-and-agent-discovery-design.md` |
| 解密 `.apkg` | `pi-web-110/lib/apkg*`（以实际文件为准）与 `apkg-publisher` README |

**当前格式事实（与 AgentHUB 代码对齐）：**

- 声明文件：`.pi/bundle.json`（格式 v3），**唯一**包身份来源（v2 旧包 `manifest.json` 回退，AgentHUB 新导入不生成它）。
- `name`：`^[\w][\w.-]{0,63}$`；`version`：SemVer 优先，未声明在 pi-web 记 `0.0.0`；库键 `<name>@<version>`；同名同版本覆盖，新版本并存；同包名跨升级保留管理员覆盖。
- 字段：`name`、`title`、`description`、`version`、`channel`、`dependencies`（字符串数组）、`tags`（≤20，每个 ≤40 字符）、`whenToUse`（≤300）、`installTarget`（`slot` 默认 / `root`）、`prompts`（≤10，每条 ≤300）、`configFiles`（≤20 个 `.pi/` 下路径，排除保留路径/凭据文件名）。
- 允许路径：`.pi/**`（`.pi/bundles/**`、`.pi/attachments/**`、`.pi/artifacts/**` 等被拒绝）、旧 `labs/**`、根 `AGENTS.md`、`readme.md`、v2 `manifest.json`、`.apkg_runtime` 白名单；凭据类（`auth.json`、`ssh.json` 等）永不进包。
- 内容约定：`.pi/skills/<name>/SKILL.md`、`.pi/prompts/*.md`（斜杠命令模板）、`.pi/agents/*.md`（子智能体 Profile）、`.pi/extensions/<name>/`、`.pi/mcp.json`（`{ mcpServers: { "<name>": { command|url|socket, ... } } }`）。
- 导出时在声明上盖 `format` 戳，导入剥离；AgentHUB 写出的 `source` 字段属于**草案**，pi-web 当前只忽略未知字段、不会使用它。是否/如何正式化为 v4 见 `docs/decisions/0001-canonical-bundle-v4.md`。

**导入到 pi-web 的现有入口**：

- 管理员模板库：`POST /api/bundles`（流式 octet-stream 或 multipart；≤200MB、条目 ≤20000、解压总量上限、自动剥一层包装目录、`.apkg` 明文头读身份）与 `GET/DELETE /api/bundles`。
- 项目/槽位导入由 pi-web 内部 `importProjectConfigBundle()` / `installBundleToSlot()` 执行，**AgentHUB 不应直接写 pi-web 的 `state/.../config-bundles` 或项目槽位**；服务化后应通过 API 或明确受管的适配层。
- 模板库条目按 `<name>@<version>` 存；pi-web 启动/访问时种子内置包（`agent-builder`、`amedac-orchestration-bot`，具体版本见 `config-bundles-store.ts` / `docs/dev/config-sharing.md`）。

### 3.2 AgentHUB ↔ apkg-publisher：加密与发布

**事实来源：**

- `apkg-publisher/README.md`：v2 密钥模型、构建变体、`pack` / `open` / `seal` / `serve` / `identity new|show`、硬化选项。
- `apkg-publisher/format.go`：`.apkg` v2 信封布局：
  - magic `APKG2` + NUL 填充 16B；formatVersion=2；headerLength；header JSON（≤4KB，明文展示用）；
  - X25519 ephemeral public；salt；content nonce；AES-256-GCM 密文；DEK nonce/wrapped key，全部以 header 为 AAD；
  - wrapKey = HKDF-SHA256(X25519(ephemeralPrivate, recipientPublic), salt, "apkg-v2-wrap")；
  - 文件指纹 = 整个 `.apkg` 的 sha256。
- `apkg-publisher/publisher.go`：发布方命令、`serve` WebUI 的 `/api/inspect`、`/api/pack`、`/api/history`、`/api/output`。
- `apkg-publisher/output_policy.go`：客户运行版 `open`/`pyopen` 只允许管道 stdout；`pack` 产物的 identity/recipient 文件在 `publisher/keys/`（**敏感，勿复制/提交**）。

**关系与边界：**

- **AgentHUB 不实现、不复制 .apkg 加解密/私钥管理**。AgentHUB 管理的是明文 canonical bundle（zip/目录）与元数据；需要加密发布时调用发布方完整版 `apkg-publisher pack`（或让 pi-web 侧完成导入）。
- `.apkg` 对 AgentHUB 是**不透明制品**：只能读明文 header（`ReadHeader` 等价信息）用于目录展示，绝不解密内容、绝不解包 `.apkg`、绝不读取 `publisher/keys/*`。
- 客户运行版 `apkg-publisher-runtime` 随 pi-web 部署，只用于 `open`/`pyopen`；发布方完整版和身份私钥只在打包机。
- 构建：`cd apkg-publisher && ./build.sh`（Go ≥1.22；`TARGET_OS`/`TARGET_ARCH` 可覆盖）生成两个二进制；硬化依赖 `harden/harden.mjs` 与 Node ≥20，Python 硬化/编译依赖 Python。AgentHUB 不负责构建它，调用前先探测二进制是否存在并报告 `apkg-publisher version`。
- **已知注意**：`apkg-publisher` 工作树有未跟踪 `publisher/`（测试/身份密钥）和 `测试用命令.txt`；不要提交。此前有 `--harden` 的 `external` 修复记录，改动/分支状态以 `git status` 为准。

### 3.3 AgentHUB ↔ pi-web：Agent 调用与鉴权（未来连接器的目标）

以下接口在 `pi-web-110` 源码中已确认（2026-12-17）：

| 接口 | 方法/路径 | 说明 |
|---|---|---|
| 新建会话/首条消息 | `POST /api/agent/new` | body 含 `cwd`/`mode`/`projectId`/`type`（`prompt`、`ensure_session` 等）/`message`/`toolNames`/`provider`/`modelId`/`thinkingLevel`/`bundleSelection` 等；响应 `{ success, sessionId, data, mode, model, thinkingLevel }`。详见 `app/api/agent/new/route.ts` |
| 发送命令 | `POST /api/agent/[id]` | `{ type: "prompt"|"steer"|"follow_up"|"abort"|"get_state"|"get_tools"|"set_model"|"set_thinking_level"|"compact"|"clear_queue"|"set_session_name"|... }`；返回命令结果。`app/api/agent/[id]/route.ts` |
| 会话状态 | `GET /api/agent/[id]` | 状态快照（含 streaming 等；可 `?systemPrompt=0` 省略大字段） |
| 事件流 | `GET /api/agent/[id]/events` | SSE；`data: <JSON>\n\n` 帧（无自定义 event 名，看 JSON 的 `type`），含 `agent_start`、`message_*`、`tool_execution_*`、`extension_ui_request`、`prompt_done`、`agent_settled`、`session_ended`/`session_shutdown` 等；见 `lib/agent-event-stream.ts`、`lib/agent-events.ts` |
| 工具/命令发现 | POST `{type:"get_tools"}` / `{type:"get_commands"}` | 可用于校验包/技能是否加载 |
| 审批/交互 | SSE `extension_ui_request` + POST `extension_ui_response`/`extension_ui_input`（以及 Web Cards 的 `custom_ui_result`/`custom_ui_message`） | 测试编排必须处理，否则可能挂起等待用户 |

**鉴权（关键限制）：**

- `requireUserIdentity`（`lib/web-session.ts`）只认：**Web 会话 Cookie** 或 **嵌入访问令牌 `emba_`**（`Authorization: Bearer emba_...`、`x-embed-token`、`?embed_token=`）；`PI_WEB_AUTH=off` 时为隐式 host admin。**平台 `sk_` 不能直接调 `/api/agent/*`**。
- 嵌入令牌换取：`POST /api/embed/auth`（`app/api/embed/auth/route.ts`）带 `{ projectId, apiKey }` 或头 `X-Platform-API-Key: sk_...` / `Authorization: Bearer sk_...`：
  1. `resolvePlatformUser(apiKey)` 向 sandbox-platform `/api/v1/auth/me` 校验并得到用户；
  2. 项目必须已绑定嵌入产品（`project.embed`）且 `project.ownerId === user.id`；
  3. 产品存在、启用，且用户在产品成员中（`embed-profiles.ts`）；
  4. `openEmbedProject()` 创建**内存态** `emba_` 令牌（默认 12h，`PI_WEB_EMBED_ACCESS_TTL_MINUTES` 可调，5m–7d；pi-web 重启即失效；每用户最多 50 个）。
- 嵌入令牌的 API 白名单：`isEmbedApiAllowed()`（`lib/embed-auth.ts`）允许 `/api/agent/new`、`/api/agent/[id]`（GET/POST）、`/api/agent/[id]/events`、`/api/agent/[id]/lease`、`/api/sessions...`、`/api/files...`、`/api/models`、`/api/skills`、`/api/git/status` 等；管理员/平台管理路由一律不可。
- 嵌入命令 type 限制：`lib/embed-agent-commands.ts` 明确拒绝 `set_tools` 与 `fork`；允许 `prompt/steer/abort/compact/set_model/set_thinking_level/navigate_tree/reload/set_session_name/clone/update_queue/clear_queue/abort_compaction/bash/abort_bash/extension_ui_response/extension_ui_input`，以及所有 `get_*`。slash 命令名另受嵌入产品 `allowedCommands` 约束。
- 结论：**AgentHUB 的 MVP 可以用“平台 `sk_` + 专用嵌入项目 → 换 `emba_`”跑通，不需要改 pi-web**；但依赖某个真实用户 Key、项目绑定、内存令牌与嵌入命令白名单。长期应给 pi-web 增加受限服务凭证或专用 Hub API（见 `docs/03-agent-integration.md` 与 ADR 0003）。

**业务/测试相关 API（pi-web）：**

- 模板库：`GET/POST/DELETE /api/bundles`；检查器 `GET /api/bundles/[name]/inspect`（`app/api/bundles/[name]/inspect/route.ts`）；MCP/可配置文件覆盖 `.../mcp`、`.../config`。
- 项目/会话列表：`GET /api/sessions`、`GET /api/sessions/[id]`、`GET /api/sessions/[id]/context?leafId=`；工具/技能：`GET /api/tools/settings`、`GET /api/skills` 等（以路由目录为准）。
- 运行中状态/待确认：`GET /api/agent/running`（含 `pendingConfirmationSessionIds`）。
- 调试面板（平台自研服务器诊断版）：`/api/agent/debug` 等；不要误认为上游 `DebugPanelView`。

### 3.4 AgentHUB ↔ sandbox-platform：身份、API Key、沙盒

**事实来源：** `../../AgentSandbox/sandbox-platform/README.md`、`docs/API-REFERENCE.md`、`src/routes/`（实际路由为准）。

- 服务：Express + TypeScript（Node ≥20，`--experimental-transform-types` 直接跑 `.ts`），默认端口 3000；sqlite（开发）/postgres（生产）；执行面可插拔（`MockExecutor`/`SshExecutor`/`ApptainerCliExecutor`）。
- 鉴权：`POST /api/v1/auth/login` 返回 `accessToken`/`refreshToken`/`user`；长期 API Key `sk_...` 通过 `X-API-Key` 或 `Authorization: Bearer` 调用 `/api/v1/*`。平台 API Key 管理路由：`/api/v1/auth/api-keys`（pi-web 登录时用短期 JWT 换一把 `pi-web <date>` 专用 key）。
- pi-web 调平台：`lib/platform/client.ts` 发 `X-API-Key: <调用者会话里的平台 key>`；登录/改密等用 Bearer JWT。AgentHUB 若要校验用户或操作容器，也应按此模式服务端转发，不把 key 暴露给浏览器。
- 容器/工作区/工具 relay：`/api/v1/containers`、`/api/v1/workspaces`、`POST /api/v1/containers/:id/tools/{read,write,edit,bash,...}`、PTY WebSocket 等；具体以平台 `docs/API-REFERENCE.md` 为准。
- **AgentHUB 的使用边界**：
  - 身份：可以直接用平台 `sk_` 作为“用户已有的平台 Key”去和 pi-web 换嵌入令牌，无需经过 sandbox-platform 自己的登录页；未来 AgentHUB 若发自己的服务凭证，可把 sandbox-platform 当作上游用户目录。
  - 沙盒：AgentHUB 运行测试时优先在连接到 Agent WebUI 的临时项目/沙盒容器里执行不可信包；如果要自己调度容器，使用平台 API，而不是在本机执行外部包代码。
  - `.env` 是真实密钥：**不要读取内容、不要打印、不要提交**；只引用 `.env.example` 的变量名。

### 3.5 其他项目

- **amedac-agent-sdks**：对外 SDK（Python/TypeScript），可能为 AgentHUB 的“外部调用/测试”提供客户端基础；先不要改它，除非任务明确。
- **e2e_playwright**：pi-web 的浏览器端测试；AgentHUB Web UI 的 E2E 可在后续参考其组织方式，当前不联动。
- **pi-web-0851 的 `lib/teaching*.ts`、`external-skills/` 等未跟踪文件**：属于用户正在做的工作，与 AgentHUB 无关，**不读不改**（除非用户要求）。

## 4. 权威来源速查

| 想确认什么 | 去看哪里 |
|---|---|
| 配置包字段/路径/校验 | `pi-web-110/lib/project-config-bundle.ts`、`lib/bundle-package-id.ts`、`lib/bundle-config-schema.ts`、`docs/dev/config-sharing.md` |
| 模板库/槽位/装配 | `pi-web-110/lib/config-bundles-store.ts`、`lib/project-bundles.ts`、`lib/bundle-layers.ts`、`docs/dev/config-sharing.md`、`docs/dev/multi-bundle-and-agent-discovery-design.md` |
| Agent 会话 HTTP/SSE | `pi-web-110/app/api/agent/`、`lib/rpc-manager.ts`、`lib/agent-event-stream.ts`、`lib/agent-events.ts` |
| 嵌入令牌/鉴权 | `pi-web-110/lib/web-session.ts`、`lib/embed-auth.ts`、`lib/embed-access.ts`、`lib/embed-agent-commands.ts`、`app/api/embed/auth/route.ts` |
| `.apkg` 格式与密钥 | `apkg-publisher/format.go`、`publisher.go`、`README.md`、`docs/security-one-pager.zh.md` |
| 平台 API/身份/容器 | `../../AgentSandbox/sandbox-platform/docs/API-REFERENCE.md`、`src/routes/`、`README.md` |
| AgentHUB 自身契约 | `docs/01-architecture.md`、`docs/02-import-contract.md`、`docs/03-agent-integration.md`、`docs/05-webui-integration.md`、`docs/07-deployment.md` |

## 5. 陷阱与不变式（接手必看）

1. **两个 pi-web 目录，别改错**：开发/格式/API 核对照 `pi-web-110`（`dev`）；`pi-web-0851` 在生产维护分支且有用户脏改动。顶层 `LabTrainingProject/README.md` 仍把 `pi-web-0851` 称为主仓库，会误导。
2. **不要让 AgentHUB 直接操作 pi-web 内部存储**：模板库目录、项目槽位账本属于 pi-web；未来集成走它的 API/受管导入，不要跨进程写文件。
3. **不要解密 `.apkg`**：AgentHUB 不碰发布方私钥；`.apkg` 在 Hub 只作为带明文头的不透明产物。
4. **`sk_` 不能直接调 pi-web Agent API**：必须换 `emba_`（见 §3.3）或后续正式服务凭证；不要把“能调平台容器 API”误认为“能调 pi-web 会话 API”。
5. **嵌入令牌有作用域与白名单**：项目绑定、用户归属、成员资格、命令 type 白名单、内存态重启失效、`set_tools`/`fork` 被拒；测试流程不能依赖这些被拒命令。
6. **外部包是代码/提示词**：hooks/扩展/脚本有执行风险；导入只复制并报告，不执行；运行时测试必须隔离。
7. **`${CLAUDE_PLUGIN_ROOT}` / `${CLAUDE_PROJECT_DIR}` 在 pi-web 当前不被解析**：导入报告会警告；不要静默改写成猜测路径。若需要支持，需提出 pi-web 侧契约（例如 bundle 根变量）并经用户批准。
8. **命名与版本细节**：`name` 一经发布不改只改 `version`；包文件身份来自包本身而非文件名；上传同名同版本原地替换；槽位里手改会被升级覆盖，部署差异走 `configFiles` 管理员覆盖。
9. **敏感文件**：`pi-web-0851` 的用户脏改动；`apkg-publisher/publisher/`；`sandbox-platform/.env`；本地任何 `auth.json`/私钥/真实 token。公开仓库标准：不写入、不提交。
10. **文档可能滞后**：顶层 README、旧 docs 与代码不一致时，以所在分支代码为准，并在本文件/相关文档记下差异。

## 6. 端口与运行环境（参考）

| 组件 | 默认地址 / 说明 |
|---|---|
| pi-web dev（`pi-web-0851`、`pi-web-110` 各自 `npm run dev`） | `http://127.0.0.1:30141`；同 checkout 只能一个 `next dev`，受 `.next/dev/lock` 约束，**不要 `next build`**；不要用 `--webpack` |
| sandbox-platform | 默认 `http://localhost:3000`（`npm start` / `npm run dev`） |
| apkg-publisher WebUI | 发布方完整版 `serve --addr 127.0.0.1:8790`（仅回环） |
| AgentHUB | 规划中，尚未分配端口（见 roadmap） |
