---
name: agenthub-publish
description: "Package the current project or an Agents bundle, validate and preview it through AgentHUB's HTTP MCP tools using share_file URLs, obtain explicit user confirmation, then publish a plain zip or encrypted APKG package."
---

# 通过 AgentHUB HTTP MCP 发布 Agents 包

本技能只编排发布流程；真正校验、打包、加密与发布由 AgentHUB 服务端完成。不要自建
tar/zip 上传接口，也不要在请求里粘贴 base64。

## 前置检查

1. 确认 AgentHUB HTTP MCP 工具可用（通常名为 `agenthub_*`）。可先调用
   `agenthub_whoami` 查看当前身份、包类型能力与 `shareOriginsConfigured`。
2. 身份凭证由 MCP 配置/WebUI 注入，**不要**要求用户把令牌或平台 API Key 发到对话里，
   也不要写入 `SKILL.md`、`.pi/mcp.json` 或配置包。
3. 如果 `shareOriginsConfigured=false`，说明 AgentHUB 未配置 `AGENTHUB_SHARE_ORIGINS`，
   停止发布并让管理员配置允许的 WebUI 地址；不要绕过 share_file 上传。
4. 如果用户要加密 APKG 但 `agenthub_whoami` 返回 `apkg.available=false`：
   检查是否处于要求发布，应告知用户管理员需配置 `AGENTHUB_APKG_BIN` /
   `AGENTHUB_APKG_RECIPIENT`，或让用户提供已用 apkg 工具生成的 `.apkg` 文件再上传。

## 第一步：检查/补全配置包

目标项目需符合 pi-web Agents 包格式：

- `.pi/bundle.json`：`name`（`^[\w][\w.-]{0,63}$`）、`title`、`description`、
  `version`（SemVer，更新已有包时必须提高版本）、可选 `tags`（≤20）、`whenToUse`、
  `prompts`、`installTarget`、`configFiles`。
- 内容位于 `.pi/**`（skills / agents / prompts / extensions / mcp.json 等）、根
  `AGENTS.md`、`readme.md`；**绝不含** `.env*`、`auth.json`、`ssh.json`、私钥、
  `credentials*`、`.git/`、`node_modules/`、`.pi/attachments/` 等。
- 不凭空编造 `name/title/version`；缺失时先补全并向用户确认。

## 第二步：打成 zip 并分享

把项目打包为 `.zip`（根目录为 `.pi/` + `AGENTS.md`/`readme.md` 等；排除 `.git/`、
`node_modules/`、`__pycache__/`、`.env*`、密钥、已有 `.apkg` 和临时文件）。如果包本身
已经加密为 `.apkg`，不要解包或重新加密，直接进入下一步。

调用平台内置 `share_file({ path: "<zip 或 .apkg 路径>" })`，读取返回的
`url`（形如 `https://<webui>/api/share/<token>`）。注意：

- 每次 `share_file` 生成的是**有时限、有下载次数上限**的链接（默认 30 分钟/10 次）；
  一次流程只创建必要的链接，不要批量创建或循环重试；
- 将 `url` 传给 AgentHUB 工具后不要记录到日志/回复正文里（除非用户要求排查）；
- 链接过期或次数用尽（`share_expired`）时重新调用 `share_file` 生成新链接。

## 第三步：校验与预览（必须）

1. 可选：`agenthub_validate_bundle({ shareUrl, filename })` 先拿到校验结果；校验不通过
   按 `issues` 修复后重新打包/分享/校验。
2. 生成发布预览：`agenthub_preview_publish({ shareUrl, filename, packageType, apkgOptions? })`。
   - 普通明文包：`packageType: "plain"`（默认）→ 发布后提供 `.zip` 下载与明文预览。
   - 用户明确要求加密/许可分发：上传明文 zip 并设 `packageType: "apkg"`，按用户确认的
     选项传 `apkgOptions`：
     - `harden`（硬化 JS/Python）、`hardenPython`、`pythonBytecode`（CPython 3.11）、
       `compilePython`（原生编译，与字节码互斥）、`stripPythonDocstrings`、
       `watermarkMd`（需服务端有客户标识）、`expiresAt`、`maxImports`。
     - `pythonBytecode` 与 `compilePython` 不能同时开启；`stripPythonDocstrings` 需要
       `compilePython`。
   - 直接分享已生成的 `.apkg`：不必指定 `packageType`（自动识别为 `apkg`），服务端只读
     明文头；版本号已写入包体不能改。
3. 预览返回后，把以下内容向用户展示并**等待明确确认**（用户未确认前绝不能调用发布）：
   - `packageType`（明文 zip 还是加密 APKG）、`draft.name/title/version/description/tags/skills`；
   - `validation.ok` 与所有 error/warning/unsupported 摘要；
   - `existingPackage`（是否同名、是否本人可发新版本、是否官方保留名）；
   - `canPublish` 与 `typeConflict`（有冲突不能发布）；
   - 加密包额外说明：打包方式（服务端打包/已加密上传）、接收方指纹、许可（有效期/最大
     导入次数）、硬化选项，以及**发布后只提供 `.apkg`、不保存明文、不提供明文导出**。
4. 如果用户要求修改标题/简介/标签/分类/图标或版本：先在对话确认新值；明文包/待加密包
   可以把修改留到 `agenthub_publish_package` 时覆盖；已加密上传的 `.apkg` 版本不可改。

## 第四步：发布

仅在获得用户明确确认后调用：

`agenthub_publish_package({ importId, title?, description?, tags?, category?, icon?, version? })`

- 一次性使用 preview 返回的 `importId`；不要重复使用已处理/过期的 `importId`。
- 成功后向用户如实汇报返回的包名、版本、包类型与链接（详情页路径通常为
  `#/p/<name>`，按实际部署地址给出），以及普通包可下载 `.zip`、加密包只能下载
  `.apkg`。

## 错误处理

- `validation_failed`：按 `details.issues` 修复文件后重新打包、分享、预览。
- `package_name_taken` / `package_name_reserved`：提示用户修改 `.pi/bundle.json` 的
  `name`（官方名或他人名不能用）；不要尝试绕过。
- `version_exists`：提高 `version` 后重新发布。
- `package_type_mismatch` / `typeConflict`：同一包类型固定，不能把明文版本发到 APKG 包
  或反过来；向用户说明并改为相同类型的版本。
- `apkg_unavailable` / `apkg_watermark_unavailable`：服务端加密打包未启用或未配置
  客户标识；告知管理员配置，或让用户上传已生成的 `.apkg`。
- `share_origin_not_configured` / `share_origin_not_allowed`：管理员需在 AgentHUB 配置
  `AGENTHUB_SHARE_ORIGINS` 包含当前 WebUI 地址；不要改走 base64/本地路径。
- `share_expired` / `share_not_found`：重新 `share_file` 获取新链接后再 preview。
- 其余错误原样向用户反馈结构化 `error/code/details`，不谎称成功。

## 安全与边界

- 不读取、打印、提交任何令牌、平台 API Key、`.env`、私钥；不把凭据放进配置包。
- 不执行 `apkg-publisher seal/open/identity`，不接触发布方私钥；加密由 AgentHUB 服务端
  使用其配置的公钥完成（或直接上传用户给的 `.apkg`）。
- `.apkg` 保护分发与静态落盘，不宣称“无法解密”；`SKILL.md`/`AGENTS.md` 进入模型上下文
  时仍是明文；导入后的普通配置也会在 pi-web 项目目录呈现。
- 不自动发布、不绕过预览与用户确认；不使用全权管理员服务 token 冒充普通用户发布。
