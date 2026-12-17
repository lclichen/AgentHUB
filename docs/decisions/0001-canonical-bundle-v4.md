# ADR 0001：内部规范以 `.pi/bundle.json` 为唯一声明，v4 作为兼容演进

- 状态：提议（草案）；2026-12-17
- 相关：`docs/02-import-contract.md`、`pi-web-110/lib/project-config-bundle.ts`、`pi-web-110/docs/dev/config-sharing.md`

## 背景

pi-web 当前配置包格式 v3 以 `.pi/bundle.json` 为唯一包声明，字段和限制已在运行时/导入器实现。AgentHUB 需要导入外部格式、做版本/检索/验证，之前调研建议做正式 JSON Schema 与 v4 扩展（来源信息、依赖、兼容范围等）。但 pi-web 是实际消费方，不能由 AgentHUB 单方面改变运行时语义。

## 决定（暂定）

1. **canonical 声明继续是 `.pi/bundle.json`**，不引入与 pi-web 竞争的第二套包清单。AgentHUB 的元数据（检索、来源、校验）保存在自己的库/旁车数据中。
2. **v4 以向后兼容方式演进**：只新增可选字段（例如 `source` 来源块），并发布正式 JSON Schema；pi-web v3 读取时忽略未知字段不会破坏现有安装。
3. **在 pi-web 正式接纳前**：`source` 字段由 AgentHUB 写入仅作溯源提示，不得假设 pi-web 使用它；任何改变 pi-web 解析/校验的 v4 字段都需要在 `pi-web-110` 侧变更并经用户批准。
4. 制品阶段先支持明文 bundle 目录/zip 与内容摘要；OCI/签名作为远期分发层（见路线图 Phase 4），不在 v4 schema 中绑定。

## 后果

- AgentHUB 的导入报告承担主要的溯源/转换诊断展示；不要把所有来源元数据都塞入 bundle 声明。
- v4 JSON Schema 草案文件单独维护（`schemas/bundle-v4.draft.schema.json`），版本变更需同步测试与 pi-web 兼容性验证。
- 如果用户决定放弃 v4 命名，仍保持“现有 v3 + 可选字段”的兼容原则。
