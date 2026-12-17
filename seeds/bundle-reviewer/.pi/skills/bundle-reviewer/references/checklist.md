# Bundle 校验清单

## 声明字段
- [ ] `name` 合法且发布后未改名
- [ ] `title` 非空；`version` 非空（推荐 SemVer）
- [ ] `tags` ≤20 项且每项 ≤40 字符；`prompts` ≤10 条且每条 ≤300 字符
- [ ] `whenToUse` ≤300 字符
- [ ] `configFiles` ≤20 个且路径在 `.pi/` 下、非保留路径

## 路径与安全
- [ ] 只有 `.pi/**`、根 `AGENTS.md`/`readme.md`/`manifest.json`、旧 `labs/**`（允许但建议迁移）
- [ ] 无 `.pi/bundles/**`、`.pi/attachments/**`、`.pi/artifacts/**`
- [ ] 无绝对路径、`..`、NUL、重复路径
- [ ] 无 `auth.json`/`ssh.json`/`.env*`/`credentials*`/私钥/证书等凭据文件

## 内容
- [ ] 每个 `.pi/skills/<name>/SKILL.md` 有 frontmatter `name` + `description`
- [ ] `.pi/mcp.json`：`mcpServers` 对象、合法 server 名、endpoint 存在、args/env/headers 类型正确
- [ ] 如出现 `CLAUDE_*` 变量：标记为待改（pi-web 不解析）
- [ ] `.pi/models.json`：providers 结构正确，无内嵌 API key
- [ ] `.pi/extensions/*/package.json` 是合法 JSON 对象
- [ ] 文件数 ≤20000、总大小 ≤200MB

## 报告格式
- `errors`: 阻断安装/发布的项（路径、声明、MCP 结构、技能必需字段等）
- `warnings`: 兼容性/体验问题（Claude 字段、非 SemVer、旧 labs 路径、大量未映射文件）
- `suggested edits`: 每项 `{ path, reason, change }`；不要直接执行破坏性修改。
