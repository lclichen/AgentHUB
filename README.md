# AgentHUB

内部 **Agent 配置包枢纽 + Agent 接入验证工作台**。

> 状态：**2026-12-17 起步（Phase 0）**。当前只有文档契约与第一批“入站导入器”CLI 骨架；HTTP 服务、数据库、Web UI、Agent 连接器与测试编排尚未实现。接手开发前请先读 [AGENTS.md](./AGENTS.md) 和 [docs/00-project-map.md](./docs/00-project-map.md)。

## 定位

AgentHUB 站在三个已有项目之间：

| 方向 | 对接对象 | 作用 |
|---|---|---|
| 配置包格式与运行时 | `pi-web-110`（当前 `dev`） | 产出 `.pi/bundle.json` + `.pi/**` 规范的配置包；后续通过 pi-web 的 Agent API 运行测试 |
| 加密分发 | `apkg-publisher` | 需要加密/许可时调用它的 CLI，不在 AgentHUB 重写 `.apkg` 密码学 |
| 平台身份与沙盒 | `sandbox-platform` | 平台 API Key（`sk_...`）身份校验；需要时把运行测试放进沙盒容器 |

AgentHUB 自身承担：

1. **规范与目录**：配置包版本、用途说明、依赖、检索、多包发布导出；
2. **外部格式入站导入**：把 Claude Code Plugin / Agent Skills / AGENTS.md / MCP 配置（后续：marketplace、APM/OpenAPM）规范化成我们的格式；
3. **Agent 接入与验证**：登记 Agent WebUI 的 URL + API Key，调用其中的 Agent 做用户辅助、插件格式检查/修正、运行测试与直接调用。

## 当前已实现（Phase 0）

- 独立项目目录与交接文档（本目录）。
- TypeScript/Node 22 CLI：`import` / `detect` / `validate`。
- 第一种入站导入管道：**目录输入**的格式识别、规范化、导入报告、写出 bundle 目录。
  - `claude-plugin`：`.claude-plugin/plugin.json` + `skills/` `commands/` `agents/` `.mcp.json`
  - `agent-skill`：根 `SKILL.md`，或多技能目录
  - `agents-md`：`AGENTS.md` / `agents.md`
  - `mcp-config`：`.mcp.json`
  - `mcp-registry`：`server.json`（remote 映射，packages 标记为需人工处理）
- 基本路径安全与 bundle 目录校验（不替代 pi-web 的完整导入闸门）。
- 12 个单元测试 + `tsc --noEmit` 通过。

**尚未实现**：zip / git / URL 源、Claude marketplace 批量导入、APM/OpenAPM、HTTP API、数据库、Web UI、密钥保管库、Agent 连接器、运行/测试编排、apkg 集成。

## 快速开始

```bash
cd agenthub
npm install
npm run typecheck
npm test

# 识别格式
npm run cli -- detect <sourceDir>

# 导入为规范 bundle 目录（先写报告预览可加 --dry-run --json）
npm run cli -- import <sourceDir> --out <outDir> --json
npm run cli -- import <sourceDir> --out <outDir> --strict

# 本地校验产物
npm run cli -- validate <outDir>
```

注意：

- Node ≥ 22.19（使用 `--experimental-strip-types` 直接运行 `.ts`）。
- 当前 CLI 仅接受**目录**输入；`--out` 目录非空时需加 `--force`。
- `--strict` 在导入报告 `requiresReview === true` 时以非零退出。
- 输出 bundle 的 `.pi/bundle.json` 中 `source` 字段是 AgentHUB 草案字段；pi-web 当前格式 v3 只读取已知字段并忽略未知字段，**不要把它当作 pi-web 已正式支持的 v4 字段**。

## 文档索引

| 文档 | 内容 |
|---|---|
| [AGENTS.md](./AGENTS.md) | 给后续 Agent 的工作手册：先读什么、命令、约定、边界、下一步 |
| [docs/00-project-map.md](./docs/00-project-map.md) | **各项目之间的关联**：pi-web / apkg-publisher / sandbox-platform 等，数据流、权威来源、陷阱 |
| [docs/01-architecture.md](./docs/01-architecture.md) | AgentHUB 架构、模块、数据模型、规划 API 与安全模型 |
| [docs/02-import-contract.md](./docs/02-import-contract.md) | 外部格式 → 内部格式映射、ImportReport、路径规则与已知缺口 |
| [docs/03-agent-integration.md](./docs/03-agent-integration.md) | 接入 Agent WebUI：连接模型、pi-web 鉴权/调用流程、测试工作流与安全边界 |
| [docs/04-roadmap.md](./docs/04-roadmap.md) | 阶段计划、当前进度、下一步任务清单 |
| [docs/decisions/](./docs/decisions/) | 架构决策记录（ADR）：定位、入站优先、Agent 连接 |
| [schemas/](./schemas/) | 雏形 JSON Schema（v4 草案、ImportReport） |

## 目录结构

```text
agenthub/
  AGENTS.md                 后续 Agent 必读
  README.md                 本文件
  package.json / tsconfig.json
  docs/                     设计、契约、项目地图、路线图、ADR
  schemas/                  JSON Schema 雏形
  src/
    cli.ts                  CLI 入口
    validate.ts             bundle 目录本地校验
    importer/
      types.ts              导入类型（draft / report / error）
      detect.ts             按标志文件识别外部格式
      paths.ts              文件遍历与路径安全
      normalize.ts          名称/版本/标签等规范化
      report.ts             ImportReport 构建器
      mcp-normalize.ts      MCP ServerEntry 规范化
      frontmatter.ts        YAML frontmatter 解析
      write.ts              把 draft 写到输出目录
      index.ts              importDirectory 门面
      adapters/             各外部格式适配器
  test/                     node:test 单测
```

## 相关项目（相对路径）

- `../pi-web-110`：当前 `dev` 分支（pi 1.10）——配置包格式与 Agent API 的权威实现。
- `../pi-web-0851`：`dev-0.85.1` 生产/维护分支；**有用户未提交改动，不要清理或覆盖**。
- `../apkg-publisher`：Go 发布器（pack/open/seal/serve/identity）；`.apkg` 加解密与硬化。
- `../../AgentSandbox/sandbox-platform`：平台账号、API Key、容器与工作区 API。

详见 [docs/00-project-map.md](./docs/00-project-map.md)。
