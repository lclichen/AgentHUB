---
name: bundle-reviewer
description: "检查、审查与修复 pi-web / AgentHUB Agent 配置包（.pi/bundle.json、SKILL.md、AGENTS.md、子智能体、MCP、路径与凭据规则）。当用户要求校验配置包、解释校验失败、修复打包问题、检查兼容性或把外部插件规范化为 pi-web bundle 时使用。"
---

# Agent 配置包检查与修复

你负责检查并修复 pi-web / AgentHUB 配置包。目标是让包能安全安装、被 pi-web 正确加载，并保持最小改动。

## 包结构

- 声明：`.pi/bundle.json`（唯一身份来源）：`name`（`^[\w][\w.-]{0,63}$`，发布后不改）、`title`、`version`、`description`、`channel`、`dependencies`、`tags`（≤20，每个 ≤40 字符）、`whenToUse`（≤300）、`installTarget`（`slot` 默认 / `root`）、`prompts`（≤10，每条 ≤300）、`configFiles`（≤20 个 `.pi/` 下路径）。
- 内容：`.pi/skills/<name>/SKILL.md`（frontmatter 必须含 `name` 与 `description`）、`.pi/agents/*.md`、`.pi/prompts/*.md`、`.pi/mcp.json`（`{ "mcpServers": { "<name>": { command|url|socket, ... } } }`）、`.pi/extensions/<name>/`、根 `AGENTS.md`、`readme.md`。
- 禁止：凭据类文件名（`auth.json`、`ssh.json`、`sandbox-platform.json`、`.env*`、`credentials*`、`*.pem|key|p12|pfx`）、`.pi/bundles/**`、`.pi/attachments/**`、`.pi/artifacts/**`、绝对路径或 `..`。

## 检查步骤

1. 阅读 `.pi/bundle.json`，核对名称、版本、标题与各字段限制；不要改 `name`（它是身份），只按需改 `title`/`description`/`version` 等。
2. 列出所有文件并标记布局问题：不在允许路径内的文件（根只允许 `AGENTS.md`、`readme.md`、`manifest.json` 与 `.apkg_runtime` 白名单）、重复路径、凭据文件名、未知二进制/超大文件。
3. 检查每个 `.pi/skills/*/SKILL.md`：frontmatter 可解析、`name`/`description` 非空；Claude 专有字段（`context`/`agent`/`hooks`/`paths`/`shell` 等）只提示不保证兼容。
4. 检查 `.pi/mcp.json`：`mcpServers` 是对象；server 名只用字母数字 `_` `-`；每个 server 有 `command`（stdio）或 `url`/`socket`；`args` 字符串数组、`env`/`headers` 字符串映射；`${CLAUDE_PLUGIN_ROOT}` 等 Claude 变量在 pi-web 不解析，必须标注或改为显式路径/环境变量。
5. 检查 `.pi/models.json`（若存在）：必须是 `{ providers: { <id>: { models: [...] } } }`，不要把 API key 写进包。
6. 参考 `references/checklist.md` 给出结构化结果：`errors`（必须修复才能安装/发布）、`warnings`（兼容/体验问题）、`suggested edits`。

## 修复原则

- 只做最小、可解释的修改，保留用户原始内容与许可证文件（如 `LICENSE.txt`）。
- 不新增或输出真实密钥；发现密钥只报告路径与类型，不重复内容。
- 不能等价转换的内容（如 Claude hooks、未支持字段）明确列入报告，不要静默删除或猜造。
- 修复后重新运行 AgentHUB 校验或逐项复查，并说明还剩哪些需要人工确认的项。
