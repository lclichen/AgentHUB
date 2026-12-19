# ADR 0005：官方已审核标记按版本摘要绑定，审核结果驱动 WebUI 直装/更新 feed

- 状态：已采纳（用户 2026-12-19 提出需求）
- 相关：`src/storage/store.ts`（package_reviews）、`src/services/hub.ts`（reviewVersion / getReviewedPackages / exportReviewedPackage）、`docs/05-webui-integration.md` §10

## 背景

用户需要在 AgentHUB 增加「官方已审核」标记：一部分经过审核的 Agents 包可以直接从 AgentHUB 安装、更新到 pi-web，而不必由管理员先手动下载并上传到平台管理中心。

## 决定

1. **审核绑定到具体版本的产物摘要（digest）**，不是包名：`package_reviews(package_name, version, digest, status, reviewer, note, ...)`。
   - 状态：`approved` / `rejected` / `revoked`；未记录 = `unreviewed`。
   - 版本内容摘要变化（例如管理员替换导入）时旧审核自动失效并标记为 revoked。
2. **包级「官方已审核」只看最新已发布版本**：只有最新 published 版本处于 approved 且 digest 匹配，包才 `reviewed=true`、带标记并进入 reviewed feed。
   - 作者发布新版本（新版本未审核）后，旧版本的审核记录保留，但包立即失去标记并退出 reviewed feed，直到管理员审核新版本通过。
   - 下架/废弃（deprecated）版本不参与。
3. **仅 AgentHUB 管理员可审核**：`POST /api/v1/packages/:name/versions/:version/review` body `{decision, note?}`；普通用户/作者本人不可审核。记录审计 `package.review.approved|rejected|revoked`。
4. **内置种子包自动审核**：`seedBuiltins()` 为新种子及已有种子版本写入 approved（`reviewer="AgentHUB 官方"`，`ensureReviewApproved` 只在无记录时插入，不会覆盖管理员后来的撤销）；`seeds/catalog.json` 可写 `"reviewed": false` 跳过。用户发布的新包默认未审核。
5. **WebUI 直装/更新 feed**：
   - 公开目录/搜索/版本增加 `reviewed`、`reviewedVersion`、`reviewedAt`，支持 `?reviewed=1` 过滤；UI 显示「✓ 官方已审核」徽标与筛选。
   - `GET /api/v1/reviewed/packages`、`GET /api/v1/reviewed/packages/:name`、`GET /api/v1/reviewed/packages/:name/export` 只提供最新已审核版本；export 返回 `.zip`（plain）或 `.apkg`（apkg），并带 `X-AgentHub-Version/Digest/Export-Sha256/Package-Type/Reviewed-At` 响应头。
   - 真正的 pi-web 直装/更新 UI 与导入动作是后续 pi-web 侧工作；AgentHUB 只提供受审核的 feed/导出与摘要校验信息。任何安装仍需经过 pi-web 自己的导入闸门（路径/凭据/MCP/`.apkg` 许可/项目信任）；ACL/网络仍按部署要求配置。

## 后果

- 审核强度与版本字节绑定，避免“审核旧版本、发布新版本冒充已审核”。
- WebUI 侧可以只信任 reviewed feed 的导出，不必管理员每次手动拉包；已安装项目不会因审核撤销被自动改动，WebUI 应停止自动更新并可提示。
- 内置种子默认已审核，便于开箱演示；普通用户包需管理员审阅后才带标记。
