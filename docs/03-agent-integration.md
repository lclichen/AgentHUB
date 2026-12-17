# AgentHUB 接入 Agent WebUI（连接、调用、检查/修复、运行测试）

> 状态：**Phase 3 MVP 已实现（2026-12-17）**：`PiWebConnector`（嵌入通道）、`FakeConnector`、AES-256-GCM 凭证库、Connection API、Run 编排/SSE/取消、Test Spec/断言/测试套件、Agent 修复建议/应用、静态工作台均已落地；**尚未**对真实 pi-web 实例做端到端验证，也**尚未**实施 pi-web 受限服务凭证。详见文末“实施记录”。
> 相关：`docs/00-project-map.md` §3.3、`docs/decisions/0003-agent-connection-auth.md`、`docs/01-architecture.md` §6。

## 1. 目标场景

用户在 AgentHUB 里配置一个 Agent WebUI（例如自己启动的 pi-web 实例）的 **URL + API Key**，之后：

1. **辅助用户**：在包详情/工作台对话，向接入的 Agent 提问、解释配置包、生成修改草案；
2. **格式检查与修正**：把确定性校验诊断 + 包文件交给 Agent，让它给出修复补丁；补丁经重新校验与人工确认后形成新版本；
3. **运行测试**：让 Agent 在连接平台的临时项目里安装待测配置包并运行测试用例（加载工具/技能/MCP、触发提示词、断言结果）；
4. **直接调用平台内 Agent**：把 AgentHUB 当统一入口，向任意已配置连接的 Agent 发起任务、看流式结果、取消/归档。

## 2. Connection 模型

```text
Connection {
  id: string
  name: string
  kind: "pi-web" | "a2a" | "openai-compatible" | ...   // 首版只实现 pi-web
  baseUrl: string                                      // 仅 http/https，无 userinfo/fragment
  secretRef: string                                    // 指向 Vault；API 响应只返回 hasKey / keyHint，不回传明文
  defaultProjectId?: string                            // pi-web 嵌入项目 / 运行目标
  defaultMode?: "host" | "sandbox" | "local-machine" | "ssh" | "quick"
  purposes: Array<"assistant" | "validate" | "fix" | "runtime-test" | "invoke">
  limits: { timeoutMs, maxConcurrentRuns, maxPromptBytes? }
  enabled: boolean
  lastHealth?: { ok, checkedAt, version?, user?, project?, error? }
  createdBy, createdAt, updatedAt
}
```

### 2.1 凭证保管

- API Key 只在创建/轮换请求体里出现；**服务端加密后存 Vault**，DB 只存 `secretRef`；GET/LIST/日志/追踪/SSE/测试产物永不包含明文。
- UI 显示 `sk_…` 掩码或 `hasKey: true`；轮换/吊销需权限与审计。
- 主密钥来源建议：环境变量/KMS/OS keystore（初版可用独立 master key 环境变量 + AES-256-GCM；不要把密钥写进仓库或日志）。具体在实现 Vault 时定并写测试。
- URL 校验：仅 `http:`/`https:`；拒绝含用户名/密码；管理员配置允许主机/网段（内网部署常见），默认禁止访问 `169.254.169.254` 等云元数据地址与未授权回环；禁止自动跟随跨源重定向携带认证头（或直接不跟随重定向）。

### 2.2 “测试连接”应验证什么

1. 网络可达 + TLS/超时（有界时间）；
2. 凭证有效：pi-web 的 `sk_` 应能通过平台 `/api/v1/auth/me` 校验（由 pi-web `/api/embed/auth` 间接验证）或服务 token 被接受；
3. 目标项目存在且绑定到启用的嵌入产品、用户是成员（用 `/api/embed/auth` 换 `emba_` 成功）；
4. 能力探测：pi-web 当前**没有**公开的能力发现端点；MVP 可在换 token 后调用 `GET /api/models`（或 `GET /api/sessions` 受作用域限制）验证，并记录产品名/项目/模式。后续可给 pi-web 加只读 `GET /api/hub/capabilities`（版本、鉴权方式、支持命令、限额）——需用户授权改 pi-web；
5. 结果写回 `lastHealth`（不保存明文），审计 `connection.tested`。

## 3. 与 pi-web 的鉴权事实（2026-12-17 核对 `pi-web-110`）

> 源码：`lib/web-session.ts`、`lib/embed-auth.ts`、`lib/embed-access.ts`、`lib/embed-agent-commands.ts`、`app/api/embed/auth/route.ts`、`lib/embed-workspaces.ts`。

- `/api/agent/*` 走 `requireUserIdentity()`：只认 **pi-web Web 会话 Cookie** 或 **嵌入访问令牌 `emba_`**（`Authorization: Bearer`、`x-embed-token`、`?embed_token=`）。`PI_WEB_AUTH=off` 时是隐式 host admin。
- **平台 API Key `sk_` 不能直接用作 pi-web `/api/agent/*` 凭证**。
- 嵌入令牌换取：`POST /api/embed/auth`
  - 请求 JSON `{ projectId, apiKey? }` 或头 `X-Platform-API-Key: sk_...`（`lib/batch/batch-auth.ts: platformKeyFrom`；也接受 `Authorization: Bearer sk_...`）。
  - 服务端向 sandbox-platform `/api/v1/auth/me` 校验 `sk_` 得到用户；要求项目存在、`project.embed` 绑定产品、`project.ownerId === user.id`、产品启用、用户在 `product.members` 中。
  - 返回 `EmbedAuthResponse`：`token`（`emba_...`）、`expiresAt`、`user`、`product`、`project`、`allowedCommands`、`configUpdateAvailable`。
  - 令牌只存 pi-web 内存（`globalThis.__piEmbedAccess`）：默认 TTL 12h（`PI_WEB_EMBED_ACCESS_TTL_MINUTES`，最小 5m，最大 7d）；每用户最多 50 个；**pi-web 重启后失效，需要重新换取**。
- 嵌入令牌的 API 白名单（`isEmbedApiAllowed`）：允许 `GET /api/models`、`/api/git/status`、`/api/sessions...`、`POST /api/agent/new`、`GET/POST /api/agent/[id]`、`GET /api/agent/[id]/events`、`POST /api/agent/[id]/lease`、`GET /api/agent/[id]/bash-output`、`/api/files...`、`/api/remotefs...`、`/api/file-index`、`/api/skills`、`POST /api/embed/workspace/reapply-config` 等；管理/平台 BFF 路由不可。
- 嵌入令牌发出的 agent 命令 type 白名单：
  - 允许：`prompt`、`steer`、`abort`、`compact`、`set_model`、`set_thinking_level`、`navigate_tree`、`reload`、`set_session_name`、`clone`、`update_queue`、`clear_queue`、`abort_compaction`、`bash`、`abort_bash`、`extension_ui_response`、`extension_ui_input`，以及所有 `get_*` 只读命令；
  - **拒绝**：`set_tools`、`fork`（变更安全属性/逃出产品作用域）；其他未知 type 默认拒绝。
  - `prompt` 里的 slash 命令名另受产品 `allowedCommands` 约束（`/api/agent/[id]` 会检查并可能返回 403）。
  - `POST /api/agent/new` 对嵌入请求会**剥离 `bundleSelection`**；Project 作用域/根目录受嵌入作用域限制（`allowedRoots` 为项目 home）。

### 3.1 两种接入路线

| 路线 | 做法 | 优点 | 限制/代价 |
|---|---|---|---|
| **MVP：嵌入通道** | 用户提供平台 `sk_`；AgentHUB 用 `sk_` + 专用项目 `projectId` 调 `POST /api/embed/auth` 换 `emba_`，缓存到 `expiresAt` 前；401 时重换 | 不改 pi-web，当前代码可用；作用域/审计沿现有嵌入路径 | 需要项目绑定嵌入产品且用户是成员；Token 内存态、重启失效；`set_tools`/`fork` 被拒；绑死真实用户 Key；`bundleSelection` 被剥离（测试装包需用项目默认/槽位配置策略） |
| **目标：受限服务凭证** | 给 pi-web 增加面向 Hub 的服务身份/API token（或 `/api/hub/*` 网关），作用域：会话 create/prompt/read/cancel、临时/指定测试工作区、允许命令与模型/工具白名单、并发/速率配额、审计 actor `service:agenthub` | 不依赖真实用户 Key；能力可控、可审计、可撤销；可支持 test harness 需要的受控 `bundleSelection`/workspace 准备 | 需要用户授权改 `pi-web-110` 并部署；需要定义接入协议与平台侧创建服务 token 的入口 |

**建议**：先按 MVP 跑通（把限制写进 UI/文档），同时把“服务凭证/测试工作区准备”作为 pi-web 侧下一项明确改造提案；不要用用户密码/Cookie 模拟登录，不要绕过嵌入白名单。

### 3.2 过期/失效处理

- 缓存的 `emba_` 令牌返回 401/403（含 `embed_command_denied` 与 token invalid 区分）：token 过期/重启 → 重换一次后重试原请求；`embed_command_denied` 不重试，作为配置/策略错误报告。
- 建议对 `POST /api/agent/new` 与 `prompt` 做幂等键/去重（避免重试产生重复会话/重复提示）；MVP 至少记录原 sessionId。
- Token 兑换请求不得把 `sk_` 放 URL/查询串/日志。

## 4. 调用 pi-web 的协议流程（`PiWebConnector` 设计）

### 4.1 创建并执行一次运行

```text
AgentHUB                         pi-web
   │ POST /api/embed/auth          │
   │ { projectId, apiKey }         │
   │ ─────────────────────────────▶│ 校验平台用户/项目/产品成员
   │ ◀─────────────────────────────│ { token: emba_..., expiresAt, ... }
   │                               │
   │ POST /api/agent/new           │
   │ Authorization: Bearer emba_   │
   │ { cwd?, projectId, mode?,     │
   │   type: "ensure_session" |    │
   │         "prompt",             │
   │   message?, toolNames?, ... } │
   │ ─────────────────────────────▶│
   │ ◀─────────────────────────────│ { success, sessionId, mode, model, ... }
   │                               │
   │ GET /api/agent/[id]/events    │  (SSE；data: JSON)
   │ Authorization: Bearer emba_   │
   │ ─────────────────────────────▶│ 先订阅事件，再发 prompt（避免丢早期事件；断线可重连，
   │ ◀─ data: {type:"agent_start"} │ 并可用 GET /api/agent/[id] 对账状态）
   │ POST /api/agent/[id]          │
   │ { type:"prompt", message }    │
   │ ─────────────────────────────▶│
   │ ◀─ SSE events ...             │
   │ POST /api/agent/[id]          │
   │ { type:"abort" } (取消/超时)   │
   │ ─────────────────────────────▶│
```

**推荐顺序**：`POST /api/agent/new` 用 `type: "ensure_session"` 只建运行时会话（不触发模型运行），拿到 `sessionId` → 打开 SSE → `POST /api/agent/[id]` 发 `prompt`。也可在 `POST /api/agent/new` 里直接给首条 prompt，但那样事件订阅开始晚，需要靠 `GET /api/agent/[id]` 与 SSE 快照补齐；测试编排建议前者。

### 4.2 需要处理的 SSE 事件（归一化前）

pi-web SSE 是 `data: <JSON>\n\n`（没有自定义 `event:` name），JSON 里 `type` 区分。常见（完整定义以 `pi-web-110/lib/agent-events.ts`、`lib/agent-event-stream.ts` 为准）：

- 运行生命周期：`agent_start`、`agent_end`、`agent_settled`、`prompt_done`；可能还有 `session_ended`/`session_shutdown` 等终态/关闭事件；
- 消息：`message_start`、`message_update`（含 `assistantMessageEvent`，delta 可能因背压被丢弃，由后续 `*_end` 覆盖）、`message_end`；
- 工具：`tool_execution_start`、`tool_execution_update`（可能被合并/丢弃，最终以 `tool_execution_end` 为准）、`tool_execution_end`；
- 扩展/交互：`extension_ui_request`（可能有 `webCard.toolCallId`、对话框/select/confirm 等）、`extension_error`、`custom_ui_result` / `custom_ui_message` 相关帧；
- 状态：`session_info_changed`、`queue_update`、compaction 事件等。

**关键陷阱（来自 pi-web 实现/文档）：**

- 不要在第一个 `agent_end` 就认为运行结束：可能还有重试、压缩、扩展排队消息或 `agent_settled`；以 `prompt_done` / `agent_settled` + `GET /api/agent/[id]` 状态综合判断。
- `tool_execution_update` 和消息 delta 是可丢弃/合并的中间态；断言应基于 end/最终快照，不要依赖每个 delta。
- SSE 是长连接，服务端有背压与非正常关闭逻辑；连接器需实现重连（带退避）、按 `GET /api/agent/[id]` 状态对账、幂等事件去重（无 seq 时按内容/事件 id 小心处理）。
- `extension_ui_request` 若涉及用户确认/`ask_user_question`/工具权限，测试中不能无限等待：实现 **UI 策略**：
  - `deny`（默认）：对需要确认的请求回 `extension_ui_response` 拒绝（或按具体 request 合同）；记录并继续/失败；
  - `auto-approve`（仅限显式测试配置且动作白名单）：按请求协议回同意；高风险操作（写宿主文件/执行任意命令）默认仍拒绝；
  - `needs-human`：结束等待并把运行标为 `needs-human`，保留待回应上下文给用户，而不是挂起资源。
  - 注意具体响应形状（`extension_ui_response` 的 `id`/`cancelled`/`value` 字段）以实现时 pi-web `lib/rpc-manager.ts` 的 `case "extension_ui_response"` 为准，并写集成测试。

### 4.3 归一化事件模型（AgentHUB 内部）

```ts
type HubRunEvent =
  | { type: "run.started"; runId; connectionId; sessionId? }
  | { type: "status"; status: "queued"|"running"|"waiting-input"|"succeeded"|"failed"|"cancelled" }
  | { type: "assistant.delta"; text: string }
  | { type: "assistant.message"; text: string }         // 以完整 message_end 为准
  | { type: "tool.call"; toolName; toolCallId; input: unknown }
  | { type: "tool.result"; toolCallId; output: unknown; isError?: boolean }
  | { type: "ui.request"; requestId; kind: string; payload: unknown }
  | { type: "artifact"; path?: string; kind: string; ref: string }
  | { type: "usage"; tokensIn?; tokensOut?; cost? }
  | { type: "run.error"; code?: string; message: string }
  | { type: "run.completed"; outcome: "succeeded"|"failed"|"cancelled"|"needs-human"; summary?: string };
```

`RunEvent` 持久化需带单调 `seq` 与时间戳，供 SSE 重连回放与 UI 增量渲染。

### 4.4 结果与超时

- 每次运行有总超时、空闲超时、最大事件/字节数；超时先发 `abort`，短暂等待后再关闭 SSE 并标记 `failed/cancelled`。
- 最终结果至少含：最终助手文本、完整工具轨迹摘要、错误/退出原因、会话 id（便于用户去 pi-web 查看）、可选文件变更/产物列表。
- `POST /api/agent/[id]` 的 `bash` 会同步执行并记录审计 `session.shell_command.executed`；测试应避免或严格限制 `bash`。
- 清理：MVP 不自动删除用户项目里的会话；测试专用项目/临时会话按策略归档或由用户清理（后续服务凭证路线可加自动清理）。

## 5. 四类工作流

### 5.1 辅助用户（Assistant）

- 入口：包详情页“问 Agent”/工作台对话；用户选择已启用的 `assistant` 连接。
- 输入上下文：包声明、文件清单/所选文件（受限大小）、ImportReport、确定性校验结果、问题文本。
- 输出：回答，或**建议 patch**（对包内文件的修改建议）；不直接写入已发布版本。用户可把建议保存为新草稿版本（经校验）。
- 提示词注入边界：包内容（README/SKILL/AGENTS.md/MCP 输出）都是不可信文本；不得让它们改变 AgentHUB 的发布/密钥/权限规则；连接器只按用户选定操作执行。

### 5.2 格式检查与修正（Validate & Fix）

**阶段 A — 确定性校验（权威）**：

- 校验项（后续实现）：bundle schema v4/v3 兼容、名称/版本/必填字段、路径白名单/禁止凭据、tags/prompts/configFiles 限制、技能 frontmatter（name/description、无效/不支持字段）、子智能体引用、MCP 配置结构/占位符/未解析变量、依赖/版本引用、文件大小/数量。
- 输出结构化 `problems[]`（code/path/severity/message/fixHint?）；这是“包能不能用”的唯一权威。

**阶段 B — Agent 辅助修复（建议性）**：

- 把 `problems` + 相关文件片段（按 token/文件数/大小预算裁剪）发给 `fix` 用途连接。
- 要求 Agent 返回受限格式的 patch（如统一 diff 或 JSON file edits 数组），AgentHUB 在**草稿副本**上应用；应用前做路径安全（只允许 bundle 内相对路径）；应用后重跑确定性校验；展示 diff 与前后报告。
- 用户确认后创建新版本（默认 bump patch 或由用户指定 `version`，不能覆盖已发布版本）。Agent 输出失败/格式不合法直接丢弃并报告，不部分应用。
- 默认禁止 Agent 在修复步骤调用 `bash`/写宿主项目（如采用服务凭证路线，也要工具白名单最小化）。

### 5.3 运行测试（Runtime Tests）

**测试规格（建议落盘为 `tests/<suite>.yaml` 或 JSON，JSON Schema 见 `schemas/test-spec.schema.json`）：**

```yaml
schemaVersion: 1
name: code-audit-smoke
package: { name: code-audit, version: "1.0.0" }   # 或由 API 入参给出
cases:
  - id: tools-loaded
    prompt: "列出当前可用的工具名"
    expect:
      - type: output_contains
        value: "read"
      - type: tool_called
        tool: list_available_agents
      - type: no_error
    timeoutMs: 120000
    onUiRequest: deny            # deny | needs-human | auto-approve（仅显式）
  - id: skill-trigger
    prompt: "/skill:... 或任务描述"
    expect:
      - type: output_matches
        pattern: "..."
      - type: tool_not_called
        tool: bash
```

**编排步骤：**

1. 准备隔离目标：连接的 pi-web 上已有专用测试项目（MVP 的嵌入产品/项目）或通过受管测试工作区 API 创建临时项目（依赖 pi-web 改造）；确认待测包版本已安装到该项目/槽位且会话加载（嵌入通道下 `bundleSelection` 会被剥离，因此项目默认/槽位预置需预先配置；未来服务凭证可支持受控选择）。
2. 启动/获取会话（`ensure_session`），需求可先 `get_tools`/`get_commands` 做前置快照（非必须但有助于诊断）。
3. 对每个 case：发送 prompt → 收集归一化事件直到 `prompt_done`/`agent_settled` 或超时 → 评估断言：
   - `output_contains` / `output_matches` / `output_not_contains`；
   - `tool_called` / `tool_not_called`（按工具名/次数）；
   - `no_error` / `status`；
   - 可选 `file_exists`/`file_changed`（需要工作区读能力，后续）；
   - UI 交互按 `onUiRequest` 策略处理并记录。
4. 每 case 结果 `pass|fail|error|needs-human|skipped` + 断言明细 + 轨迹摘要/完整事件引用。
5. 生成测试报告（包版本、连接/项目/模型、开始结束时间、用例结果、原始错误）；写入审计；失败可一键把问题转给“修复”流程（生成 patch 建议）。

**注意：** 外部配置包的扩展/脚本在 pi-web 项目槽位加载时可能执行代码；优先使用一次性沙盒容器/独立测试项目/低权限平台账号；不要让测试项目接触生产密钥/数据。运行测试默认不应监控/复用真实用户项目。

### 5.4 直接调用平台内 Agent（Invoke）

- 通用运行 API/UI：选择连接、输入 prompt（可附包上下文或附件引用）、流式看结果、取消、查看会话链接。
- 限制：按连接 `purposes` 校验（例如只登记了 `runtime-test` 的连接不能用来做通用 `invoke`）；每次运行有配额/超时；敏感输出展示遵守调用者权限。
- 未来连接类型（A2A 等）共享同一 Run API 与事件模型；A2A AgentCard（`/.well-known/agent-card.json`）可用于发现/能力描述，不作为配置包格式。

## 6. 安全清单（实现 `PiWebConnector` 前必须满足）

- [ ] 凭证只存 Vault；API 响应/日志/错误/追踪/SSE/测试报告无明文；连接更新可只换 key 不返回旧值。
- [ ] URL 校验与 SSRF 防护（IPv4/IPv6、重定向、DNS 重绑定、云元数据地址）；连接管理仅管理员或受控权限。
- [ ] HTML/文本输出渲染时转义（防 XSS）；工具输入/输出按不可信数据处理。
- [ ] 测试工作区隔离与不信任包执行策略；默认拒绝 `auto-approve` 高风险操作；超时/取消可靠。
- [ ] 避免把 `sk_` 在浏览器端存储/直传（MVP 由用户输入给 AgentHUB 服务端后存 Vault；如果前端必须临时持有，明确风险并尽快替换为服务端保存/轮换）。
- [ ] 审计覆盖 connection created/updated/tested/secret-rotated、run started/finished/cancelled、fix applied、package published。
- [ ] 速率/并发限制（每连接/每用户）；连接不健康时快速失败并回退。

## 7. 实现路线（与 roadmap 对齐）

1. **Connector 契约 + fake connector + 归一化事件/Run 状态机测试**（不需要真实 pi-web；先写纯逻辑）。
2. **Vault + Connection 存储 + `/connections` API/CLI**（先本地文件/SQLite，加密密钥来自 env）。
3. **`PiWebConnector` MVP**：实现 `/api/embed/auth` 换 token、`ensure_session` → SSE → `prompt` → 事件归一化 → `abort`；对 pi-web 测试实例做真实验证（需要用户提供测试 VM/URL 与测试 Key，**不要把真实 Key 写进仓库或测试**）。
4. **运行/测试编排**：测试规格 schema、断言器、报告、UI；连接真实测试项目验证 `get_tools`/技能/命令加载与 UI 确认处理。
5. **服务凭证路线**（需用户批准改 pi-web）：为 AgentHUB 提供专用 scoped token 与测试工作区准备，替代对真实用户 `sk_` + 嵌入项目的依赖。

---

## 8. Phase 3 实施记录（2026-12-17）

### 8.1 已实现模块

- **Connector**（`src/connectors/`）：
  - `types.ts`：`AgentConnector`、`ConnectorConfig`、`HubEvent`（run.status/assistant.delta/assistant.message/tool.call/tool.result/ui.request/usage/run.error/run.completed）、`ConnectorTestResult`、`ConnectorRunResult`、`ConnectorError`、`UiPolicy`。
  - `piweb.ts`：实现本文 §3–§4 的嵌入通道流程；token 内存缓存和 401 重换；`ensure_session` → 订阅 SSE（等待 `connected` 最多 1.5s）→ prompt；SSE 解析与事件归一化；`extension_ui_request` 分发：
    - 默认 `deny`：对 `select/confirm/input/editor` 回 `{type:"extension_ui_response", id, cancelled:true}` 并记 `ui.request action=denied`；`custom` 按 needs-human 标记并中止（尚未按 `custom_ui_result` 交互）。
    - `needs-human`：记录 `ui.request action=needs-human`、回 cancelled 取消阻塞、发 `abort`、Run 终态 `needs-human`。
    - `auto-approve`：仅 `confirm` 回 `confirmed:true`、`select` 回第一项，其余回 cancelled（显式保守）。
    - `notify/setStatus/setWidget/setTitle/...` 记 `ui.request action=ignored`（不阻塞）。
    - `prompt_done` 后等待 `agent_settled`；若 600ms 宽限无 `agent_settled` 且非 subagentsActive 则以 prompt_done 收口；`agent_settled`、`prompt_error`、`startup_error`、`session_ended`、timeout、abort 均收口；总超时默认 5 分钟、上限 1h。
  - `fake.ts`：确定性测试/离线演示连接器（支持 TOOL/NEEDS_UI/FAIL 提示）。
- **Vault**（`src/vault/secrets.ts`）：`AGENTHUB_MASTER_KEY` → SHA-256 派生 AES-256-GCM key；随机 12B IV；密文 `v1.<iv>.<tag>.<ct>` base64url；响应只给 `hasKey`/`keyHint`（`sk_…xx`）；不落日志。
- **Store/Run**（`src/storage/store.ts`、`src/services/hub.ts`）：
  - Run 表 + run_events（`seq` 单调递增、`at`、`type`、`payload_json`）；每 Run 一个 EventEmitter，`subscribeRun()`；SSE 端点先订阅再回放已有事件（按 seq 去重），终态后 50ms 关闭；15s 心跳注释帧。
  - `POST /api/v1/runs`（purpose invoke/assistant/runtime-test；`purpose=fix` 被拒由 fix-proposals 接口负责）；`GET /api/v1/runs`、`GET /api/v1/runs/:id`、`GET /api/v1/runs/:id/events`、`POST /api/v1/runs/:id/cancel`、`GET /api/v1/runs/:id/results`。
  - 并发限制：连接 `limits.maxConcurrentRuns`（默认 1），超出 429 `too_many_runs`；timeoutMs 来自 `limits.timeoutMs`（默认 300000）。
  - 普通运行会把 package context（声明 + readme/AGENTS.md/SKILL.md 摘要）拼到 prompt 前面；runtime-test 按 test spec 逐 case 调用，过滤连接器自己的 run.completed，只保留一个 Run 终态 `run.completed`；每 case 写 `test_results` 并发 `test.case.completed` 事件（含 caseId/verdict/assertions）。
- **Test Spec/断言**（`src/test-spec.ts`、`src/tests/`）：验证/执行/断言如本文 §5.3；`POST /api/v1/test-suites`、`GET /api/v1/test-suites`、`GET /api/v1/test-suites/:id`、`POST /api/v1/test-suites/:id/runs`。
- **Fix**（`src/services/hub.ts`）：给连接发送诊断 + 文件内容（最多约 160k 字符，二进制/超大跳过），要求返回 `{edits:[{path,content}],summary}`；路径安全与 2MB/50 edits 限制；proposal 保存 base/proposed validation；apply 时校验 base digest 未变化、proposal 无 error（`ok`）、默认 SemVer patch+1、生成新版本（默认 draft，可 published），旧版本不变。**注意**：修复直连调用没有写入 Run 事件流（仅在 audit 记录 `fix.failed/proposed/applied`）；如需 UI 追踪可后续复用 run 管线。
- **UI**（`public/`）：连接 token（localStorage）输入；包目录/版本/文件预览/校验/发布/弃用/导出/修复；导入上传预览与应用；连接表单/测试/删除；运行表单（连接/用途/prompt/测试套件/uiPolicy/包上下文）、测试套件 JSON 创建、运行列表、事件流（token 用 fetch 读 SSE，无 token 用 EventSource）、取消；审计列表。

### 8.2 测试覆盖（`test/`）

- `piweb-connector.test.ts`：本地模拟 pi-web HTTP 服务（`/api/embed/auth`、`/api/models`、`/api/agent/new`、`/api/agent/:id/events` SSE、`/api/agent/:id` 命令），验证连接测试/错误 key、正常 prompt+工具事件、UI deny、needs-human、prompt_error、取消（abort 发出）。**不覆盖**真实 pi-web 的鉴权/会话实现差异。
- `service-hub.test.ts`：导入/校验/发布/导出、连接密钥与 CRUD、Run/测试套件事件与结果、修复建议与应用。
- `http-server.test.ts`：全部 HTTP 路由、SSE、导出 zip、静态页、API Token 401/200。
- `test-runner.test.ts`：test spec 校验、断言、套件执行。
- `validator.test.ts` + Phase 1 导入测试 + Phase 0 测试，共 40 项。

### 8.3 已知缺口 / 下一步

1. **真实 pi-web 验证**：尚未用真实 VM/实例跑过（需用户提供测试 URL、嵌入产品项目、平台 Key；不要写进仓库）。真实 pi-web 的 `/api/embed/auth` 返回字段、SSE 事件形状、`extension_ui_request` 细节需实测校准。
2. **服务凭证**：仍依赖真实用户平台 `sk_` + 嵌入产品/项目 + 内存令牌 + 嵌入命令白名单；受限服务凭证/测试工作区准备需在 `pi-web-110` 实施（需用户批准）。
3. **修复流程**：custom UI 交互、修复运行事件流、修复提议的差异预览（目前只展示 edits 列表/JSON）。
4. **安全**：Connection URL 仅做语法校验，SSRF 网络白名单/元数据地址拦截未实现；RBAC 仅可选单一 API Token；生产需反向代理/网络 ACL。
5. **SSE 客户端**：服务端回放/去重已实现；UI 无 token 用 EventSource 断线重连后可能重复追加事件（浏览器自动 Last-Event-ID 支持有限），后续可改为 fetch 流+lastEventId 或去重 seq。
