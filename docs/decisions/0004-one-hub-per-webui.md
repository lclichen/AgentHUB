# ADR 0004：默认部署拓扑为“一个 WebUI ↔ 一个 AgentHUB”，跨 AgentHUB 内容同步后置

- 状态：已采纳（用户 2026-12-18 明确方向）
- 相关：`docs/04-roadmap.md`、`docs/05-webui-integration.md` §9、`docs/06-mcp-and-apkg-publishing.md` §9、`src/auth/providers.ts`

## 背景

此前为应对“多台服务器上的 WebUI 各自连接独立身份平台”，AgentHUB 引入了多身份平台 registry、外部身份表与账号绑定。用户随后明确：后续 WebUI 与 AgentHUB 会**一一对应、共同部署**，以便直接复用该 WebUI 所使用的平台用户身份；多个 AgentHUB 之间的内容同步以后再设计。

## 决定

1. **默认推荐拓扑：一个 WebUI ↔ 一个 AgentHUB（同机/同环境共同部署）**。每个 AgentHUB 只接自己 WebUI 所使用的那个身份平台，复用该平台的用户身份与 API Key；`AGENTHUB_PLATFORM_URL` 指向同机身份平台即可，无需配置 `AGENTHUB_AUTH_PROVIDERS`。
2. **既有多平台能力保留为可选兼容层**，不回退：单平台配置继续注册为 `id="default"` 并保持 `trustedAdmins=true`；Web 登录页仅在配置了多个 provider 时显示平台选择器；个人中心仅在多 provider 时显示绑定表单（单平台只显示当前身份说明）。缺少 provider 参数时单平台自动使用唯一 provider。
3. **跨 AgentHUB 内容同步（多实例同步/镜像/离线快照）明确后置到 Phase 4**，当前不做。各 AgentHUB 是独立的内容域：
   - 包/版本/统计/审计/APKG 密文制品都各自存储；同名包在不同实例互不影响（不同实例的用户也不做跨实例统一身份）。
   - 现有内容交换方式：公开包导出 zip、APKG 包导出 `.apkg`（不透明密文，无需解密即可复制）；以后若设计同步，优先同步**已发布版本 + 展示元数据**（增量游标/token/来源实例标识），不解密 `.apkg`，不共享 SQLite 数据目录/草稿/会话/审计。
4. **共同部署下的身份复用边界不变**：WebUI BFF 仍通过 `/api/v1/auth/exchange` 用当前用户平台 API Key 换 `agenthub_sid` 会话（单平台时无需 `X-Auth-Provider`）；不信任客户端自报的用户头。Agent 侧仍用个人访问令牌 `ahub_...` 或平台 API Key +（多平台时）`X-Auth-Provider` 调 HTTP MCP。

## 后果

- 部署与运维简单：一个 WebUI 配套一个 AgentHUB 与一个身份平台，默认变量即可工作；多平台绑定仅作为少数“一个 AgentHUB 服务多个平台”场景的扩展。
- 多台机器/多套部署之间暂不共享目录、用户、统计数据；需要跨实例分发内容时先走导出/导入或等待 Phase 4 同步设计。
- 文档（README、`docs/05` §9、`docs/06` §9、`.env.example`）需要注明“1:1 为默认、多平台为可选、同步后置”。
