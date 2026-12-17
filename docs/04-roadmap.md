# AgentHUB 路线图与状态

> 更新：2026-12-17。完成后请更新本文件（勾选 + 日期 + 对应提交/测试），不要只改代码。

## 总览

| 阶段 | 目标 | 状态 |
|---|---|---|
| Phase 0 | 项目立项、交接文档、CLI 入站导入第一版 | **基本完成（2026-12-17）** |
| Phase 1 | 导入管道补全 + 确定性校验 + 规范 v4 草案 | 未开始 |
| Phase 2 | AgentHUB 服务骨架、目录/版本/检索、连接与凭证库 | 未开始 |
| Phase 3 | 校验/修复工作流 + 运行测试编排 + 工作台 UI | 未开始 |
| Phase 4 | 多 WebUI 同步/镜像、APM 等更多适配、OCI/签名/SBOM（远期） | 未开始 |

## Phase 0 — 立项与第一版导入（2026-12-17）

已完成：

- [x] 新建 `LabTrainingProject/agenthub/` 独立项目目录。
- [x] 交接文档：`README.md`、`AGENTS.md`、`docs/00-project-map.md`、`docs/01-architecture.md`、`docs/02-import-contract.md`、`docs/03-agent-integration.md`、`docs/04-roadmap.md`、三个 ADR。
- [x] `src/cli.ts`：`detect` / `import`（`--out` / `--dry-run` / `--force` / `--json` / `--strict` / `--format`）/ `validate`。
- [x] 入站导入器（目录输入）：`claude-plugin`、`agent-skill`、`agents-md`、`mcp-config`、`mcp-registry`。
- [x] `ImportReport`（mapped/adapted/unsupported/findings/requiresReview/digest）。
- [x] `writeBundleDraft()`（路径校验 + `.pi/bundle.json` + 文件写出）、`validateBundleDirectory()`（轻量本地校验）。
- [x] 12 个单元测试通过；`npm run typecheck` 通过。
- [x] `schemas/` 雏形（ImportReport、bundle v4 草案、test spec 草案）。

Phase 0 遗留（转 Phase 1 开头处理）：

- [ ] CLI 端到端测试（真实子进程覆盖 import/detect/validate 退出码与 JSON）。
- [x] 对齐非 SemVer 版本处理：`writeBundleDraft` 允许非空字符串（与 pi-web 一致），导入报告仍对非 SemVer 发 warning（2026-12-17）。
- [ ] `schemas/import-report.schema.json` 与类型/测试自动校验。
- [ ] 清理代码小问题（例如未用字段/边界测试）并补 JSDoc；保持 `npm test` 绿色。

## Phase 1 — 导入与规范（下一步优先）

目标：把“导入外部格式”做成可信、可预览、可校验的完整管道，并固定与 pi-web 的规范契约。

- [ ] 输入源扩展：zip（安全解包：条目数/大小/解压比限制、symlink/硬链接/设备文件拒绝、路径穿越拒绝、包装目录剥离、编码处理）；git/URL 需白名单与显式同意（不在本轮自动拉取）。
- [ ] `claude-marketplace` 批量导入：解析 `marketplace.json`、`plugins[].source`（相对路径/github/git-subdir/url/archive/npm；`command` 源不自动执行）、保留 marketplace 名与条目来源。
- [ ] `apm`（OpenAPM）适配：`apm.yml`、`apm.lock.yaml`、`apm-policy.yml` → 依赖/skills/MCP 映射与 digest 校验；外部源仅允许白名单。
- [ ] MCP Registry `packages[]` 映射规则（或明确只支持 remotes；不自动安装）。
- [ ] 确定性校验器：bundle schema 校验、路径/凭据检查、技能 frontmatter、子智能体、MCP 配置结构、引用存在性、大小/数量限制；输出结构化 problems。
- [ ] bundle v4 草案 schema 落地（`source` 等字段是否进 v4 需用户/pi-web 协调，先保持 pi-web v3 兼容）；写 `validate` 命令版本。
- [ ] 与 pi-web 的兼容性测试：挑选 fixture 产出 bundle，在 `pi-web-110` 的导入路径做一次集成验证（需要授权/测试环境）。
- [ ] 为 `pi-web` 侧提出明确接口请求（不擅自改）：
  - 是否接受 `source` 元数据字段（暂不要求）；
  - 是否支持 bundle 根路径变量（替代 `${CLAUDE_PLUGIN_ROOT}`）；
  - 服务凭证/测试工作区能力（见 Phase 3）。

## Phase 2 — AgentHUB 服务与目录

目标：中心化服务化，多个 pi-web 实例可查/拉/同步内部包；连接与凭证可管理。

- [ ] 服务骨架（Node HTTP/框架待定；先 `/health` + `/api/v1/imports` 预览 + 测试）。
- [ ] 存储决策：SQLite 起步、模型抽象/迁移保留 PostgreSQL 路径（ADR 落地）；内容寻址制品目录。
- [ ] 包目录/版本/检索：`Package`/`PackageVersion`、`GET /api/v1/packages`（L1 摘要/搜索/标签/能力）、版本列表/详情/检查器文件清单、发布/撤回、审批与 RBAC。
- [ ] 导入 API：上传/路径引用 → staging → ImportReport → `apply`；幂等/去重；审计。
- [ ] 多包导出：选择多个包/版本 → 发布清单/zip；`.apkg` 加密导出通过配置调用 `apkg-publisher`（可选、先探测二进制；不复制密钥）。
- [ ] Connection + Vault + `/connections` API/UI：加密存储、CRUD、轮换、URL 校验/SSRF 策略、`testConnection`。
- [ ] 审计模块与基础观测（结构化日志/指标）；限流/配额。
- [ ] Web UI 骨架（包列表/详情、导入预览/报告、连接管理）；可参考 pi-web/platform 风格但独立实现。

## Phase 3 — Agent 校验、修复与运行测试

目标：实现本项目的第二个核心价值——“配置 Agent WebUI 后，用 Agent 做辅助/检查/修复/运行测试”。

- [ ] Connector 接口 + fake connector + 归一化 `HubRunEvent`/Run 状态机（单测先行）。
- [ ] `PiWebConnector` MVP（嵌入通道）：
  - `POST /api/embed/auth` 换 `emba_`，缓存/过期重换；
  - `ensure_session` → 先订阅 SSE → `prompt` → 归一化事件 → `prompt_done`/`agent_settled` 收口 → `abort`；
  - SSE 重连/重放、背压/丢失 delta 处理、`extension_ui_request` 策略（deny/needs-human/显式 auto-approve）；
  - 真实 pi-web 测试环境验证（需用户提供测试 VM URL/Key，**不把 Key 写库/仓库**）。
- [ ] 测试规格 schema（JSON Schema + YAML 示例）、断言引擎、测试结果/报告存储。
- [ ] 运行时测试编排：隔离测试项目/槽位、安装待测包、前置快照（get_tools/get_commands）、逐 case 运行、报告；失败转修复。
- [ ] 确定性校验 + Agent 修复：把 problems + 文件上下文发给 `fix` 连接；受限 patch 格式应用草稿、重新校验、diff 预览、人工确认生成新版本（不自动发布）。
- [ ] 工作台 UI：包详情“问 Agent”、校验/修复 diff 视图、测试运行与轨迹、连接健康。
- [ ] **服务凭证路线**（需用户批准再改 pi-web）：给 AgentHUB 专用 scoped token/测试工作区准备，降低对真实用户 `sk_` + 嵌入项目的依赖。

## Phase 4 — 远期

- [ ] 多 WebUI 实例同步/镜像与离线快照（供内部多实例按需检索/拉取；只同步已发布版本与元数据，不解密 `.apkg`）。
- [ ] A2A 连接器（AgentCard `/.well-known/agent-card.json`）与目录元数据输入；OASF 兼容探索。
- [ ] OCI 制品后端 / 签名（cosign/Sigstore）/ SBOM（CycloneDX/SPDX）/ 溯源（SLSA）评估。
- [ ] Upstream 兼容检查：定期对照 Claude Plugin / Agent Skills / MCP Registry / APM 规范变化。

## 接手指引（按角色）

- **只改导入器**：先读 `docs/02-import-contract.md`，在 `src/importer/adapters/` 加 adapter + 映射测试 + 报告代码；更新 contract 与本路线图。
- **只改服务/目录**：先读 `docs/01-architecture.md` 与 `docs/00-project-map.md`；不要在未确认存储决策前引入大依赖；先写健康检查/契约测试。
- **只改 Agent 连接**：先读 `docs/03-agent-integration.md` 和 ADR 0003；先实现 fake connector 与事件归一化；再对 `pi-web-110` 测试实例验证。
- **需要动 pi-web/apkg-publisher/sandbox-platform**：先向用户确认范围；在对应项目自己的分支/worktree 修改；遵守其 `AGENTS.md`/文档与工作树约束，不要从 agenthub 顺带提交其他仓库。
