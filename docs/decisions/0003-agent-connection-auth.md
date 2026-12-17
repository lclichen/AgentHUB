# ADR 0003：接入 Agent WebUI 的凭证路径——MVP 复用嵌入通道，目标为受限服务凭证

- 状态：已采纳（方向）；服务凭证部分待用户批准改 pi-web；2026-12-17
- 相关：`docs/03-agent-integration.md`、`docs/00-project-map.md` §3.3

## 背景

用户要求 AgentHUB 能配置 Agent WebUI 的“链接 + API Key”，用平台内 Agent 做辅助、格式检查/修正、运行测试。核对 `pi-web-110` 后确认：

- `/api/agent/*` 只接受 Web 会话 Cookie 或嵌入令牌 `emba_`；平台 API Key `sk_` 不能直连；
- `POST /api/embed/auth` 可用 `sk_` + 项目 id 换 `emba_`（要求项目绑定启用的嵌入产品、用户归属且为产品成员）；令牌为内存态、默认 12h、并受 `isEmbedApiAllowed` / `isEmbedAgentCommandTypeAllowed` 限制（拒绝 `set_tools`、`fork`；`POST /api/agent/new` 剥离 `bundleSelection`）；
- 平台 `sk_` 由 sandbox-platform 签发/校验（`/api/v1/auth/me`、`/api/v1/auth/api-keys`）。

## 决定

1. **所有连接的 API Key 在 AgentHUB 服务端加密保存**（Vault），表格只存引用；响应/日志/追踪/SSE/测试报告永不出现明文。前端不直接跨源调用被连接 Agent。
2. **首版 `PiWebConnector` 走 MVP 嵌入通道**：
   - 用户在连接里配置 WebUI `baseUrl`、平台 `sk_`（存入 Vault）、专用测试项目 `projectId`；
   - AgentHUB 调 `POST /api/embed/auth`（服务端）换 `emba_`，缓存并在过期/401 时重换；
   - 调 `/api/agent/new`（`ensure_session`）→ 订阅 `/api/agent/[id]/events` → `/api/agent/[id]` 发 `prompt`/`abort`；
   - 不尝试绕过嵌入白名单（如 `set_tools`/`fork`），并把嵌入限制写进连接健康/错误提示。
3. **目标形态**：给 pi-web 增加面向 AgentHUB 的受限服务凭证（或专用 `/api/hub/*` 网关），限定测试工作区、允许命令/工具/模型、并发/速率；审计 actor 为 `service:agenthub`；可受控准备测试项目与包选择。该改造**需要用户明确批准后再在 pi-web 分支实施**，AgentHUB 先定义契约与 fake connector 测试。
4. 连接的 URL 管理遵守 SSRF/出站策略（仅 http/https，管理员可配允许主机，拒绝云元数据地址/凭证跨源重定向）。

## 后果

- MVP 期间“运行测试”依赖预配置的嵌入项目（包的默认槽位/配置），无法通过嵌入 token 动态 `set_tools`/`fork`/`bundleSelection`；测试用例需在项目初始化时准备好目标包与设置。
- 连接测试/健康状态应明确区分：网络不可达、`sk_` 无效、项目未绑定/非成员、token 过期、命令被嵌入策略拒绝、模型/会话错误。
- 不要在 AgentHUB 中实现“用用户名密码登录 pi-web”或存储用户 Cookie 作为捷径。
