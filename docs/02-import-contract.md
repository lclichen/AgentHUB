# 外部格式入站导入契约

> 状态：2026-12-17 **Phase 1 已实现**：目录/zip 输入、`claude-plugin`/`agent-skill`/`agents-md`/`mcp-config`/`mcp-registry`/`apm`/`internal-bundle` 适配器、Claude marketplace 本地批量导入（CLI）、确定性校验器与测试。**任何外部格式都只导入为内部规范，不直接执行、不静默丢弃、不自动发布。**
> 对应代码：`src/importer/`；相关 ADR：`docs/decisions/0002-inbound-first.md`、`0001-canonical-bundle-v4.md`。

## 1. 总原则

1. **入站优先**：外部生态兼容首先是把外部配置包导入成我们的 `.pi/bundle.json` 格式；不作为等价的对外导出适配优先项。
2. **确定性、可审计**：相同输入 → 相同输出与报告（除时间戳/来源路径）；每一步映射/转换/不支持都进 `ImportReport`。
3. **不静默丢内容**：不能映射的文件、字段、能力必须进入 `unsupported` / `adapted` / findings；`requiresReview` 指示人工确认。
4. **不执行、不自动信任**：hooks/扩展/脚本/包安装一律不在导入阶段运行；可执行内容需要后续信任与运行测试。
5. **路径/大小安全**：不允许绝对路径、`..`、符号链接、NUL/控制字符；设文件数/大小上限（服务化后加解压总量限制）；凭据永不出现在包中。
6. **与 pi-web 对齐**：名称/版本/标签/路径/元数据限制以 `pi-web-110/lib/project-config-bundle.ts`、`lib/bundle-package-id.ts`、`lib/bundle-config-schema.ts` 为准。

## 2. 导入管道

```text
source（当前：目录；规划：zip / git / URL / 上传流）
  ├─ 1. 识别 Detect          标志文件（detect.ts）
  ├─ 2. 读取/隔离            限制遍历、拒绝 symlink（paths.ts）；zip 需解压隔离与限额（未实现）
  ├─ 3. Adapter Normalize    外部格式 → CanonicalBundleDraft + ImportReport（adapters/*）
  ├─ 4. 产物安全校验         normalizeBundlePath + MCP/元数据基本校验；更严格 schema 待补
  ├─ 5. 预览报告             ImportReport；requiresReview；可人工检查 draft 文件
  └─ 6. 写出/落库             CLI: writeBundleDraft()；服务：应用→PackageVersion（未实现）
```

当前实现不写库、不发布；`importDirectory()` 纯读取，`writeBundleDraft()` 只写本地输出目录。

## 3. 当前适配器与映射

### 3.1 Claude Code Plugin（`claude-plugin`）

**识别**：存在 `.claude-plugin/plugin.json`。

**元数据映射：**

| Claude 字段 | 内部 `.pi/bundle.json` | 规则/告警 |
|---|---|---|
| `name`（必填） | `name` | 归一化到 `^[\w][\w.-]{0,63}$`（非法字符→`-`，清理首字符，截断 64）；变化时 `adapted` + `name-normalized` warning；原值进 `source.originalName` |
| `displayName` | `title` | 缺失时用归一化后的 `name`；映射记 `adapted` |
| `description` | `description` | 截断 2000 字符 |
| `version` | `version` | 去前导 `v`；缺失填 `0.0.0` 并 warning；非 SemVer 保留原值并 warning |
| `keywords` | `tags` | 去空白/去重，最多 20 个、每个 ≤40 字符；非字符串丢弃 |
| `dependencies` | `dependencies` | 仅字符串数组；对象/其他形态 warning，不自动转换 |
| — | `channel` | 固定 `stable` |
| — | `installTarget` | 固定 `slot` |
| — | `source`（草案） | `{ format: "claude-code-plugin", originalName, originalVersion? }` |
| `author`/`homepage`/`repository`/`license`/`icon`/`types`/`engines` 等 | 不写入声明 | 在 findings 里 `claude-metadata-recorded-in-report` 记录字段名（避免悄悄丢掉） |

**文件映射：**

| 来源（默认） | 同时候选 manifest 路径字段 | 目标 | 说明 |
|---|---|---|---|
| `skills/**` | `skills`（string 或 string[]） | `.pi/skills/**` | 目录复制；也检查 `SKILL.md` frontmatter 缺失/invalid 并告警（`skill-*` warnings） |
| `commands/**` | `commands` | `.pi/prompts/**` | `.md` 文件或目录；单文件时映射到 `.pi/prompts/<basename>` |
| `agents/**` | `agents` | `.pi/agents/**` | 同上 |
| `.mcp.json` 的 `mcpServers` | `mcpServers`（inline 对象或路径字符串） | `.pi/mcp.json` | 合并（后定义覆盖并警告）；MCP 规范化见 §3.5；MCP 源存在时会写出 `.pi/mcp.json`（无有效 server 时可能为空对象） |
| 根 `AGENTS.md`/`agents.md` | — | `AGENTS.md` | 大写优先；两者同时存在时 warning |
| 根 `README.md`/`readme.md` | — | `readme.md` | 大写重命名记 `adapted` |
| `.claude-plugin/plugin.json` | — | 不写入包 | 仅读取 |

**明确不支持（报告为 `unsupported` + warning，不复制）：**

- `hooks/` 或 manifest `hooks`
- `lspServers` / `.lsp.json`
- `outputStyles` / `output-styles/`、`monitors/`、`themes/`、`workflows/`、`evals/`
- manifest `userConfig`：不自动映射到 pi-web 配置；报告键名并 `unsupported`
- 其余未识别/未映射文件：逐一进 `unsupported`（不静默丢弃）

**已知缺口/注意：**

- `manifest.mcpServers` 若为对象，当前按 `{ <serverName>: <ServerEntry> }` 处理；若为“含 mcpServers 的文档”需先确认实际 Claude 规范（目前不自动剥壳）。
- `.mcp.json` 与 manifest `mcpServers` 均出现同名时后者覆盖，报告 `mcp-server-shadowed` warning（当前顺序：先 `.mcp.json`，后 manifest）。
- Claude `${CLAUDE_PLUGIN_ROOT}` / `${CLAUDE_PLUGIN_DATA}` / `${CLAUDE_PROJECT_DIR}`：**保留原值并报告 `mcp-claude-placeholder-needs-review`**；pi-web 当前不解析这些变量，导入后必须人工替换/等待 pi-web 支持。
- Claude skill 扩展 frontmatter 目前**原样保留**（不重写），仅在 standalone Skill 导入时报告 warning；Claude plugin 导入也会检查 `SKILL.md` 必需 name/description。
- 实际上 Claude plugin 规范若将 commands 改为 skills（或同时存在）时，需要后续跟进；本版本按默认目录/字段映射。

### 3.2 Agent Skills（`agent-skill`）

**识别**：根 `SKILL.md`；或根下直接子目录有 `SKILL.md`；或 `skills/<x>/SKILL.md`。目录里任意层级的 `SKILL.md` 都会被 adapter 发现（`find` 规则为 `SKILL.md` 或 `*/SKILL.md`）。

**布局：**

- 单技能（无论 `SKILL.md` 在根、包装目录还是子目录）：包名 = 技能名（frontmatter `name` 或所在目录名，归一化）；`title` = frontmatter `name`/目录名；`description` = frontmatter `description`；`version` 默认 `0.0.0`（warning）；`source.format = "agent-skills"`。
- 多技能（≥2 个 `SKILL.md`）：包名 = 源根目录名（归一化）；`title` = 根目录名；`description` = `Agent Skills bundle (...)`；所有技能放到 `.pi/skills/<skill-name>/...`。
- Frontmatter `name` 归一化与冲突：不同技能归一化后重名时依次加 `-2`、`-3` 并 warning `skill-name-collision`。
- 技能目录下所有文件（`references/`、`scripts/`、`assets/` 等）复制到 `.pi/skills/<name>/`，保留相对路径。
- 保留 `SKILL.md` 原文（不重写 frontmatter）；解析 frontmatter 用于校验/报告。
- Claude 扩展字段检测：`when_to_use`、`argument-hint`、`context`、`agent`、`hooks`、`paths`、`shell` → `adapted` + `skill-extension-fields-needs-review` warning；`allowed-tools` 保留并产生 info。`disable-model-invocation` 是 pi-web 已有字段，不告警。
- 根目录中不属于任何技能的额外文件：`unsupported`。

**待补（未实现）：**

- 真正的 frontmatter 规范化/字段重写（目前只报告）；
- 技能 zip 的单根目录自动剥壳（由后续 zip 输入层处理）；
- 名称/描述格式且与 pi SDK 技能加载规则完全一致的校验（需对照 pi 1.10 行为写测试）。

### 3.3 `AGENTS.md`（`agents-md`）

**识别**：根 `AGENTS.md` 或 `agents.md`。

- 复制为根 `AGENTS.md`（小写源文件重命名记 `adapted`）；内容原样。
- 包名 = 源目录名（归一化）；`title` = 源目录名；`description` = 首行（去 Markdown 标题后截断 300）；`version = 0.0.0`（warning）；`source.format = "agents-md"`。
- 嵌套 `AGENTS.md`、其他文件：`unsupported`（单 bundle 只承载根说明文件）。
- 未来若支持“外部仓库级 AGENTS.md 层级规则”→ 需要明确哪一层成为包根，不能自动压平。

### 3.4 `.mcp.json`（`mcp-config`）

**识别**：根 `.mcp.json`。要求 JSON 对象且含对象型 `mcpServers`，否则 `ImportError`。

- 映射到 `.pi/mcp.json`：`{ "mcpServers": { ... } }`。
- 包名 = 源目录名；`version = 0.0.0`（warning）；`source.format = "mcp-config"`。
- 每个 server 经 `normalizeMcpServerEntry()`：
  - 保留/校验字段：`command`、`url`、`socket`、`args`、`env`、`cwd`、`headers`、`bearerToken`、`bearerTokenEnv`、`auth`（none/bearer/oauth）、`disabled`、`directTools`、`includeTools`、`excludeTools`、timeout 数字、若干 `ServerEntry` 透传字段（`oauth`、`lifecycle`、`protocolVersion`、`tasks`、`inheritEnv`、`caFile`、`requestHeadersCommand`、`literalEnv`、`clientMetadataUrl`、`toolPrefix`、`exposeResources`、`debug`、`trace`）。
  - `type`（Claude 用）→ `transport`（仅 `sse`/`http` 需要写；`stdio` 省略），非法 type 报错。
  - 未知字段：丢弃并 `mcp-field-dropped` warning（pi-web 虽放行未知字段，但导入阶段不静默转发）。
  - 没有 `command`/`url`/`socket` 或结构错误 → `mcp-server-invalid` error（跳过该 server），整体 `requiresReview=true`。
  - server 名不符合 `^[A-Za-z0-9_-]+$`：跳过并 `mcp-server-name-invalid` warning。
  - 含 `CLAUDE_*` 占位符：保留原值 + `mcp-claude-placeholder-needs-review` warning。
- 其余文件 `unsupported`。

> 与 pi-web 校验关系：pi-web `validateMcpConfigText` 要求 `mcpServers` 对象且每个 server 有 endpoint；本适配器只输出满足该形状的条目（无效条目跳过并报告）。

### 3.5 MCP Registry `server.json`（`mcp-registry`）

**识别**：根 `server.json`。

- 必须含字符串 `name`；`version` 缺失/非精确版本会 warning（`version-needs-review` / `mcp-registry-version-range`）；`description` 截断 2000。
- 包名：registry 名把 `/` 换 `-` 后归一化（如 `io.github.acme/demo-mcp` → `io.github.acme-demo-mcp`），变化记 `adapted`；`title` = `title` 或 registry 名；`source.format = "mcp-registry"`。
- `remotes[]`：
  - 每个 `url` 生成一个 MCP server，名字取 registry 名最后一段（正规化 `[^A-Za-z0-9_-]+`→`-`），后续加 `-2`,`-3`；
  - `type: "sse"` → `transport: "sse"`；其余视为默认 http（不写 transport）；
  - `headers` 支持对象（string 值）或 `[{name, value}]` 数组（非字符串值 warning 需手工配置）；输出到 `.pi/mcp.json` 的 `headers`。
- `packages[]`：**不自动转成 command/args，不安装**；每个进 `unsupported`（`packages[i]`）+ `mcp-registry-package-needs-manual-mapping` warning。若只有 packages 没有 remotes，仍写空 `mcpServers: {}` 并 warning `mcp-registry-no-remotes`，`requiresReview=true`。
- 其余文件 `unsupported`。

**待补**：MCP Registry 的 `packages[].runtimeHint` / `runtimeArguments` / `environmentVariables` / `transport` 到 pi-web command/args/env 的安全映射规则（需要产品决策，避免自动安装未知包）。

### 3.6 Claude Code marketplace / APM / 其它（未实现）

- `claude-marketplace`（`.claude-plugin/marketplace.json`）：识别已实现但 adapter 抛 `ImportError`。规划：批量解析 `plugins[]` 的 `source`（相对路径/github/git-subdir/url/archive/npm/command），逐个拉取/导入为候选，保留 marketplace 条目名、来源与 `strict`/manifest 覆盖规则；不得自动执行 `command` 源。
- `apm`（`apm.yml`、`apm.lock.yaml`、`apm-policy.yml`）：规划映射 skills/mcp 依赖与 lock 的 commit/sha256；外部 git 依赖需显式允许并固定 digest；policy 作为校验配置。
- `internal-bundle`：识别为已规范包（`.pi/bundle.json`）但暂不重新导入；未来可做 schema 升级/再校验。
- `a2a`/OASF：仅作为未来目录元数据输入，不混同包内容格式。

## 4. 名称、版本与元数据规则

与 pi-web 对齐（实现见 `src/importer/normalize.ts`）：

- `normalizeBundleName(raw, fallback)`：非 `[A-Za-z0-9_.-]` 连续段→`-`；去前导 `.`/`-`；折叠连续 `-`；截断 64；若仍不合法退回 fallback 或加 `pkg-` 前缀；返回 `{name, changed}`。
- `normalizeVersion(raw)`：去前导 `v`；空→`0.0.0` + warning；非 SemVer 保留原值 + warning。
- `normalizeTags`：字符串 trim，截断 40，去重，最多 20 个。
- `normalizePrompts`：压空白、截断 300、去重、最多 10 条（当前适配器未使用，留给后续外部格式映射/手工导入）。
- `truncateText(value, max)`：压空白后截断加 `…`。

版本容忍：pi-web 允许任意非空版本字符串（SemVer 优先排序，`rolling`/`latest` 等排在其后）。`writeBundleDraft` 只要求版本非空；`normalizeVersion` 对缺失填 `0.0.0`，对非 SemVer 保留原值并 warning（原值也会进来源信息）。

## 5. ImportReport

`src/importer/types.ts` 定义，样例：

```json
{
  "schemaVersion": 1,
  "detectedFormat": "claude-plugin",
  "generatedAt": "2026-12-17T10:00:00.000Z",
  "source": {
    "path": "/abs/path/to/plugin",
    "digest": "sha256:<tree digest>"
  },
  "package": {
    "name": "Acme-Review-Plugin",
    "version": "1.2.3",
    "title": "Acme Review"
  },
  "mapped": [
    { "from": "skills/review/SKILL.md", "to": ".pi/skills/review/SKILL.md", "kind": "skill" }
  ],
  "adapted": [
    { "path": "name", "what": "normalized plugin name \"Acme Review Plugin\" -> \"Acme-Review-Plugin\"" },
    { "path": "README.md", "what": "renamed to readme.md" }
  ],
  "unsupported": [
    { "path": "hooks", "what": "Claude Code hooks is not supported by pi-web bundles; not imported" },
    { "path": "extra/note.txt", "what": "unmapped file from Claude plugin" }
  ],
  "findings": [
    {
      "code": "mcp-claude-placeholder-needs-review",
      "severity": "warning",
      "message": "MCP server \"fs\" uses CLAUDE_PLUGIN_ROOT; pi-web does not resolve these Claude variables...",
      "detail": { "server": "fs", "placeholders": ["CLAUDE_PLUGIN_ROOT"] }
    }
  ],
  "requiresReview": true
}
```

- `mapped`：源路径 → 目标路径 + 类别（`skill`/`prompt`/`subagent`/`instructions`/`readme`/`mcp`）。
- `adapted`：归一化/重命名/保留但需注意的转换（按路径或字段）。
- `unsupported`：未导入的能力/文件；非空即 `requiresReview=true`。
- `findings`：`info | warning | error`；`code` 稳定，供 UI/测试/Agent 修复消费；`detail` 放结构化上下文。
- `requiresReview`：存在 `warning`/`error` 或 `unsupported` 非空即为 true。
- `source.digest`：对目录内排序文件（路径+内容）做 SHA-256，格式 `sha256:<hex>`；后续服务端可用于去重/幂等（未来若加时间/权限元数据需定义独立 hash）。

`schemas/import-report.schema.json` 是同一结构的 JSON Schema 雏形（保持同步）。

## 6. 写出与本地校验

`writeBundleDraft(draft, outDir, { force? })`（`src/importer/write.ts`）：

- 校验包名（必须已是合法名称，不再自动改）、`title` 非空、`version` 非空（允许非 SemVer 字符串，与 pi-web 一致）；
- 校验所有文件路径 `normalizeBundlePath()`、不允许 `.pi/bundle.json` 在 `files` 中、不允许重复目标路径；
- 目标目录存在且非空时需 `force`；
- 写 `.pi/bundle.json`（`{...package}`，不生成 `format` 打戳——那是 pi-web 导出层的动作）；
- 写所有文件（创建目录）；返回 `bundleJson` 与 `filesWritten`。
- **不是原子安装**：失败可能留下部分文件；未来服务层用 staging + 校验 + rename。

`validateBundleDirectory(dir)`（`src/validate.ts`，轻量）：

- 校验 `.pi/bundle.json` 存在/JSON/对象/名称/`title`/`version`/`installTarget`/tags 数量与长度/prompts 数量与长度；
- 遍历目录（跳过 symlink），允许 `.pi/**`、根 `AGENTS.md`、`readme.md`、`manifest.json`；拒绝 `.pi/bundles/**`、`.pi/attachments/**`、`.pi/artifacts/**`、`.pi/.bundle-lock.json`；根凭据文件名（`auth.json`、`ssh.json`、`sandbox-platform.json`、`.bundle-lock.json`、`.env`）拒绝；其他根路径报 `outside the allowed bundle layout`；
- 不校验 MCP/models 结构、技能 frontmatter、`.apkg` 许可/信任、APKG runtime 白名单——这些由 pi-web 导入闸门负责（不要在本项目重复实现完整闸门）。

## 7. 服务化后的导入流程（规划）

1. 上传/引用源（zip 流、目录路径仅受管挂载、git URL 需白名单与凭据）→ 存 staging，先算原始 `sourceDigest`。
2. 隔离解包：限制条目数/单文件/总解压量、拒绝 symlink/硬链接/设备文件/`..`/绝对路径/ZIP 加密、UTF-8/UTF-16/GBK 文本解码；检测包装目录。
3. 格式识别（可显式指定 adapter，但需校验输入匹配）。
4. Adapter → draft 存 staging（不落库）；报告返回给调用方预览。
5. `apply` 时跑更严格校验（未来 bundle v4 schema + deterministic validators），写入内容寻址存储 + `PackageVersion(draft)`，需要审核/发布权限才 `published`。
6. 导入的源/来源信息（`source`）随版本保存；接口返回报告供检查器 UI 与 Agent 修正使用。

## 8. 后续 TODO（按优先级）

- [ ] 补 CLI 端到端测试与 `--dry-run`/`--json`/exit code 覆盖。
- [ ] zip / git 输入层（安全解包 + 大小限制 + 包装目录剥离）。
- [ ] `bundle-v4` 草案 schema 与确定性校验器（manifest/skills/agents/MCP 引用/路径/依赖版本）。
- [ ] Claude marketplace 批量导入；APM/OpenAPM 适配器。
- [ ] pi-web 侧确认：是否支持 `source` 字段、是否支持 bundle 根路径变量（替换 `CLAUDE_PLUGIN_ROOT`）。
- [ ] 导入报告 JSON Schema 与代码自动同步（测试校验 schema）。
- [ ] 与 pi-web 的导入闸门做对比测试（同一 fixture 输出能被 `pi-web-110` 的 `importProjectConfigBundle` 接受，必要时在 pi-web 侧跑集成测试）。

---

## 9. Phase 1 实施补充（2026-12-17）

### 9.1 zip 源与 canonical bundle 再导入

- `importZipBuffer(buffer, { filename?, format?, maxEntries?, maxTotalBytes?, maxFileBytes? })`（`src/importer/zip.ts`）：
  - 解包到系统临时目录（用完即删），不直接相信 JSZip 清洗后的 entry.name：先校验原始名字（`unsafeOriginalName`）再校验规范化路径；拒绝 `..`/绝对路径/重复条目。
  - 默认上限：20,000 条目、解压总量 200MB、单文件 100MB；输入 zip 本身 ≤200MB（HTTP 上传限制）。
  - 扫描 ZIP central directory 检测 Unix symlink 条目（mode `S_IFLNK`）并拒绝整包（JSZip 不保留 unixPermissions，读取侧需自行扫描）。
  - 跳过 `__MACOSX/`、`.DS_Store`、`Thumbs.db`；若全部文件共有一个顶层目录则剥离该 wrapper（但**不剥** `.pi` / `labs` / `.apkg_runtime`，避免 canonical bundle 被误剥）；剥离记录 `zip-wrapper-removed` info finding。
  - `report.source` 改为 `{ path: filename|<zip>, digest: "sha256:<zip bytes>" }`；再跑 `importDirectory` 做格式识别与适配。
- `internal-bundle` 适配器（`src/importer/adapters/internal-bundle.ts`）：读取根 `.pi/bundle.json`（要求 name/title/version），保留声明字段（含未知字段/source）并复制全部文件到 draft；随后由确定性校验器检查路径/凭据/结构。供上传 pi-web 导出的现有 bundle 做目录化/校验/修复。

### 9.2 Claude marketplace（`claude-marketplace`，CLI 批量）

- 识别：`.claude-plugin/marketplace.json`。
- `importMarketplace(root)`（`src/importer/adapters/marketplace.ts`）返回 `MarketplaceImportResult`：`{schemaVersion:1, format:"claude-marketplace", marketplace:{name,owner?,pluginCount}, entries:[{name, sourceKind, sourceRef, status:"imported|skipped|failed", result?, error?}], warnings}`。
- 仅导入**本地相对 source**：
  - `source` 为相对路径字符串（非 `<scheme>:`、非 `git@`），或对象 `{source:"local"|"path"|"relative"|"", path|dir:"..."}`。
  - 解析后必须仍在 marketplace 根内（realpath 校验）；符号链接逃逸拒绝。
  - 每个本地目录调用 `importDirectory()`，保留各自 package。
- 外部 source（github/git/url/npm/command/archive 等）**不自动拉取/执行**：entry status=`skipped`，error 说明手工处理；缺失/非法路径 status=`failed`。
- CLI：`agenthub import-marketplace <sourceDir> --out <outDir> [--force] [--json] [--strict]`；每个 imported 包写到 `<out>/<packageName>/`。服务端批量 API 尚未实现。

### 9.3 APM / OpenAPM（`apm`）

`importApm(root)`（`src/importer/adapters/apm.ts`）当前支持范围（启发式、保守）：

- 读取 `apm.yml`（YAML mapping）：`name`（→ bundle name 归一化）、`version`（normalizeVersion）、`description`、`keywords`/`tags`；`targets` 存在但未含 `pi` 时 warning `apm-target-pi-missing`（仍导入）。
- 本地技能：
  - 根 `skills/**/SKILL.md`（常见布局）：复用 Agent Skills 导入逻辑合并到 `.pi/skills/`；
  - `dependencies.apm[]`（字符串本地相对路径，或对象 `{path}`）：目录内含 `SKILL.md` 时合并；`{git: ...}` 或非本地路径进 `unsupported` + `apm-external-dependency` warning，**不拉取**。
  - 本地路径必须 realpath 在包根内；越界/缺失按非本地处理并 warning。
- MCP：根 `.mcp.json`（或 `mcp.json`）的 `mcpServers`，以及 `dependencies.mcp`（server map / `{servers:{...}}` / 带 `name` 的数组）→ `.pi/mcp.json`（经 `normalizeMcpServersMap`）；合并同名后者覆盖 warning；形状不支持则 warning+unsupported。
- 根 `AGENTS.md`/`README.md` 按既有规则映射；`apm.lock.yaml`、`apm-policy.yml` 只解析后在 findings 记录 info（`apm-lock-noted` / `apm-policy-noted`），**不写入 bundle**；锁文件完整性校验尚未实现。
- 其余文件 unsupported；`source.format = "apm"`。尚未实现依赖解析/安装、policy 强制执行、git/npm 拉取。

### 9.4 确定性校验器（`src/validators/bundle.ts`）

- 导出 `validateBundleDraft(draft)`、`loadBundleFromDirectory(dir)`、`validateBundleDirectoryFull(dir)`（以及兼容包装 `src/validate.ts` 的 `validateBundleDirectory`）。
- 报告：`{schemaVersion:1, ok, checkedAt, package?, issues: ValidationIssue[], summary:{errors,warnings,infos,files,bytes}}`；`ok = errors === 0`。
- 检查项：
  - 声明：name 规则、title/version 非空（非 SemVer 仅 warning，pi-web 容忍字符串 version）、channel/dependencies/tags(≤20/≤40)/whenToUse(≤300)/prompts(≤10/≤300)/configFiles(≤20，`.pi/` 下，排除保留路径与凭据名/扩展 package.json)/installTarget。
  - 文件：路径安全、重复路径、文件数 ≤20000、总量 ≤200MB、凭据文件名（`auth.json`/`ssh.json`/`sandbox-platform.json`/`.env*`/`credentials*`/`*.pem|key|p12|pfx`）永不允许、`.pi/bundles|attachments|artifacts` 拒绝、根仅允许 `AGENTS.md`/`readme.md`/`manifest.json`/`.apkg_runtime` 白名单、`labs/` 仅 info。
  - `.pi/mcp.json`：JSON、`mcpServers` 对象、server 名 `[A-Za-z0-9_-]`、endpoint command/url/socket、args/env/headers/auth/transport/timeout 类型；引用 `CLAUDE_*` 时 warning `mcp-claude-placeholder`。
  - `.pi/models.json`：providers/models 基本结构，拒绝仅 modelList 旧格式。
  - `.pi/skills/*/SKILL.md`：frontmatter 有效性、name/description 必填（error）、Claude 扩展字段 warning。
  - `.pi/agents/*.md`、`.pi/prompts/*.md`：frontmatter 解析 warning。
  - `.pi/extensions/*/package.json`：JSON 对象校验（error）。
- 测试：`test/validator.test.ts`（合法、MCP、技能/保留路径/凭据、models/扩展）。

### 9.5 尚未覆盖 / 后续

- 导出/导入校验器不替代 pi-web：信任、`.apkg` 许可/完整性、runtime 路径白名单、MCP 实际连接探测、cross-repo 集成测试仍需 pi-web 侧完成。
- git/URL 远程导入、marketplace 服务端批量 API、MCP `packages[]` 安装映射、schema 自动同步测试仍未做（见 roadmap Phase 1 未完成项）。
