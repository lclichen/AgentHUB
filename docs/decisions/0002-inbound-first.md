# ADR 0002：外部生态兼容以“入站导入”为优先，对外导出限于内部发布

- 状态：已采纳（用户 2026-12-17 明确补充）；实现进行中
- 相关：`docs/02-import-contract.md`、`docs/04-roadmap.md`

## 背景

调研覆盖了 Claude Code Plugins/Marketplace、Agent Skills、AGENTS.md、MCP Registry、Microsoft APM/OpenAPM、A2A/OASF、OCI 等。用户明确：**外部生态兼容主要是需要支持外部的格式导入成我们的格式**；之前提到的“对外多个 Agent 一键导出用于发布”仍需要，但不以“把我们的格式转成各种外部标准”为主线。

## 决定

1. 兼容投入优先给**入站适配器**：识别外部格式 → 规范化 → ImportReport → 内部 canonical bundle。
2. 首批：Claude Code Plugin、Agent Skills、AGENTS.md、`.mcp.json` / MCP Registry `server.json`；第二批：Claude marketplace 批量导入、APM/OpenAPM；A2A/OASF 仅作为目录/远程 Agent 元数据输入，不混入包内容格式。
3. 对外发布导出先做**内部格式**：按包/版本清单导出 zip/打包产物，需要加密/授权时调用 `apkg-publisher`。外部格式导出适配（如生成 Claude plugin）降级为远期可选项，优先级低于入站。
4. 导入永不静默丢失或静默执行：不能映射的能力/文件进 `unsupported`，可执行内容不在导入阶段运行。

## 后果

- 路线图 Phase 1 重点是导入管道与校验；不排“导出成 Claude Plugin/APM”。
- 若用户后续提出具体对外格式需求，再单独立项并重新评估优先级。
