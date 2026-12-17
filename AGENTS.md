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
   - 架构/API/数据模型：`docs/01-architecture.md`
   - 计划与下一步：`docs/04-roadmap.md`
4. `docs/decisions/`：已定方向；推翻前先写明理由并新增 ADR。

## 当前状态（2026-12-17）

- **Phase 0 已完成**：项目目录、交接文档、CLI 入站导入第一版（目录输入）与 12 个测试。
- **已实现**：`detect` / `import` / `validate` CLI；适配器 `claude-plugin`、`agent-skill`、`agents-md`、`mcp-config`、`mcp-registry`；路径安全、ImportReport、写出 `.pi/bundle.json` + 文件、本地目录校验。
- **未实现**：zip/git/URL 输入、Claude marketplace、APM/OpenAPM、HTTP 服务/DB/UI、Agent 连接与密钥库、运行/测试编排、apkg 集成、pi-web 服务凭证改造。
- **不要假设**文档中的规划 API、数据表、连接器已经存在。

## 常用命令

```bash
cd LabTrainingProject/agenthub
npm install
npm run typecheck
npm test
npm run cli -- detect <sourceDir>
npm run cli -- import <sourceDir> --out <outDir> [--dry-run] [--json] [--strict] [--force]
npm run cli -- validate <outDir>
```

- Node 22+；`npm test` 用 `node --experimental-strip-types --test`。
- TS 使用 NodeNext + `allowImportingTsExtensions`，相对导入写 `.ts` 后缀；禁止 `enum`/装饰器等非可擦除语法（沿用 `--experimental-strip-types` 的约束）。
- 不要新增运行时依赖前不说明理由；当前只有 `js-yaml`。
- 改动行为时同步更新 `docs/` 对应契约与 `docs/04-roadmap.md` 状态；新增关键决策加一个 `docs/decisions/000N-*.md`。

## 代码约定

- 导入器永不“静默丢内容”：不能映射的内容进入 `unsupported` / `adapted` / `findings`，并让 `requiresReview` 为真。
- 路径必须先经 `normalizeBundlePath()`；不跟随符号链接（`walkFiles` 跳过并报告）。
- 外部包是**不可信输入**：不执行包内脚本/hooks/扩展，不把密钥写进 bundle 或报告。
- 名称/版本/标签规则对齐 pi-web：`lib/project-config-bundle.ts`、`lib/bundle-package-id.ts`（见 `pi-web-110`）。
- 错误分两类：格式不可导入用 `ImportError`（带 findings）；单个条目不合法用报告 findings + 跳过/标记，不中断整个导入。
- 报告里的路径用 POSIX 相对路径。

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
- **apkg**：`.apkg` v2 明文 header + X25519/HKDF/AES-GCM；AI 代理不接触密钥；`pack`/`seal`/`serve` 仅发布方完整版，客户运行版只有 `open`/`pyopen`/`identity show`。AgentHUB 处理明文 bundle；需要 `.apkg` 时交回 apkg-publisher 或 pi-web。

## 下一步（按 `docs/04-roadmap.md`）

最近的高价值工作：

1. 导入管道补齐 zip/git 输入、streaming/大小限制、重复条目与大小上限测试；补 CLI 端到端测试。
2. 引入 `bundle-v4` 草案 schema 的正式校验（目前 `source` 字段仅 AgentHUB 写入）；明确 APM/OpenAPM 与 Claude marketplace 映射。
3. 设计并实现 AgentHUB 服务骨架（建议先只读 `GET /health` + imports API），再决定 SQLite/Postgres 存储。
4. 写 `PiWebConnector` 前先确认接入 pi-web 的凭证方案：MVP 走 `/api/embed/auth`，长期建议给 pi-web 加受限服务凭证（需要用户授权改 pi-web）。

## 完成定义（DoD）

- 改代码：`npm run typecheck` + `npm test` 通过；新增/修改的行为有测试；更新相关 docs 与 roadmap。
- 改契约：`docs/02-import-contract.md` / `docs/03-agent-integration.md` 与实现一致，并写 ADR（若改变了既定方向）。
- 报告结果忠实：未实现/未验证的项明确写出，不把草案说成 pi-web 已支持。
