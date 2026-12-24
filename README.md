<p align="center">
  <img src="./public/logo-full.png" alt="AgentHUB" width="360" />
</p>

<p align="center">
  <strong>Agent 配置包广场与发布服务</strong><br/>
  浏览、发布、审核并分发 pi-web Agent 配置包，让 Agent 在会话内完成校验、预览与发布。
</p>

## 特性

- **Agent 广场**：分类、搜索、详情、喜欢、安装与下载统计，支持普通用户发布和迭代自己的 Agents 包。
- **两类 Agents 包**：普通明文 zip 与加密 `.apkg`；加密包服务端调用 `apkg-publisher` 打包，仅保存密文并禁止明文导出。
- **官方审核**：按版本摘要绑定审核状态，提供「✓ 官方已审核」标记与 reviewed feed，供 WebUI 直接安装/更新已审核版本。
- **HTTP MCP**：`POST /mcp` 提供 `agenthub_*` 发布工具；Agent 通过 pi-web 内置 `share_file` 链接上传，无需把文件内容塞进模型上下文。
- **身份与权限**：默认复用同机 Agent 平台账号（单平台），也可接入多个独立平台；支持个人 MCP 访问令牌。
- **导入与校验**：支持 Claude Code Plugin、Agent Skills、AGENTS.md、MCP 配置、MCP Registry、APM、内部 bundle 与 zip 导入，并执行确定性校验。
- **管理台**：导入、审核、连接、运行测试、修复建议与审计日志。

技术栈：Node.js ≥ 22.19（原生 TypeScript 剥离运行）、`node:http`、`node:sqlite`、原生 HTML/CSS/JS，无构建步骤。

## 快速开始

```bash
npm install
npm run typecheck
npm test

# 启动服务与 Web 广场（默认 http://127.0.0.1:8791）
export AGENTHUB_MASTER_KEY="请使用高强度随机值"
export AGENTHUB_PLATFORM_URL="http://127.0.0.1:3000"   # Agent 平台地址
export AGENTHUB_SHARE_ORIGINS="http://127.0.0.1:30141"  # 允许的 WebUI 来源（share_file）
npm run serve
```

仅本地查看界面时可临时跳过登录（生产禁用）：

```bash
AGENTHUB_AUTH_DISABLED=1 npm run serve
```

完整环境变量见 [`.env.example`](./.env.example)，生产部署（systemd、APKG 单接收方配置、备份恢复）见 [`docs/07-deployment.md`](./docs/07-deployment.md)。

## HTTP MCP

Agent 通过 MCP 发布 Agents 包时使用个人访问令牌（广场「个人中心」创建）：

```text
Endpoint: http://<agenthub-host>:8791/mcp
Header:   Authorization: Bearer ahub_...
```

也可以使用平台 API Key（`sk_...`）配合 `X-Auth-Provider`。上传文件请先在 pi-web 会话中调用 `share_file`，再把返回的链接传给 `agenthub_preview_publish`。工具清单与调用约定见 [`docs/05-webui-integration.md`](./docs/05-webui-integration.md)。

## 文档

| 文档 | 内容 |
|---|---|
| [docs/00-project-map.md](./docs/00-project-map.md) | 项目地图：与 pi-web、apkg-publisher、sandbox-platform 的关系 |
| [docs/01-architecture.md](./docs/01-architecture.md) | 架构、数据模型、API 与安全模型 |
| [docs/02-import-contract.md](./docs/02-import-contract.md) | 外部格式导入约定与校验规则 |
| [docs/03-agent-integration.md](./docs/03-agent-integration.md) | Agent 接入与验证工作流 |
| [docs/04-roadmap.md](./docs/04-roadmap.md) | 路线图与当前进度 |
| [docs/05-webui-integration.md](./docs/05-webui-integration.md) | WebUI 接入契约（认证、发布、MCP、审核与直装 feed） |
| [docs/06-mcp-and-apkg-publishing.md](./docs/06-mcp-and-apkg-publishing.md) | MCP 发布链路与 `.apkg` 集成说明 |
| [docs/07-deployment.md](./docs/07-deployment.md) | 生产部署、运维与备份恢复 |
| [docs/decisions/](./docs/decisions/) | 架构决策记录（ADR） |
| [AGENTS.md](./AGENTS.md) | 仓库内开发与协作约定 |

## 开发

```bash
npm run typecheck
npm test
npm run cli -- --help
```

目录结构：

```text
public/          Web 广场与管理台（无构建）
src/importer/    目录 / zip / 外部格式导入与校验
src/services/    业务编排（包、审核、发布、运行、测试、审计）
src/storage/     SQLite 与内容寻址制品库
src/auth/        平台身份认证与多平台 registry
src/apkg/        .apkg 头部解析与服务端打包封装
src/mcp/         HTTP MCP 工具与 share_file 拉取
src/server/      HTTP API、SSE 与静态资源
seeds/           内置示例 Agents 包
docs/            设计、契约、部署与决策记录
```

相关项目与权威来源见 [`docs/00-project-map.md`](./docs/00-project-map.md)。
