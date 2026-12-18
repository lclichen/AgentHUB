# Agents 包发布助手

内置发布助手技能：在 pi-web 会话中通过 AgentHUB HTTP MCP（`/mcp`）与内置 `share_file`
完成「检查 → 打包分享 → 校验预览 → 用户确认 → 发布」流程，支持普通明文 zip 与加密
APKG 包。

- 技能：`.pi/skills/agenthub-publish/SKILL.md`
- 需要 pi-web 侧配置指向 AgentHUB 的 HTTP MCP 服务；用户凭证由部署/用户级 MCP 配置注入
  （个人访问令牌 `ahub_...` 或身份平台 API Key + `X-Auth-Provider`），**不要写进本包**。
- 服务端需配置 `AGENTHUB_SHARE_ORIGINS` 才能拉取 `share_file` 链接；如需服务端加密
  APKG，还需配置 `AGENTHUB_APKG_BIN` 与 `AGENTHUB_APKG_RECIPIENT`。

详细契约见 AgentHUB 仓库 `docs/05-webui-integration.md` §9 与
`docs/06-mcp-and-apkg-publishing.md` §9。
