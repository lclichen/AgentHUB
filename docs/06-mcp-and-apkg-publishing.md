# AgentHUB MCP 服务、发布 Agent 与 apkg 融合设计（提案）

> 状态：**2026-12-18 已实现 HTTP MCP + share_file 上传 + 两类包（plain/apkg）+ 服务端 apkg-publisher 打包 + 多平台身份**；本文档 §1–§8 保留最初的提案与取舍记录，**实际实现契约以文末「9. 已实现方案（2026-12-18）」和 `docs/05-webui-integration.md` §9 为准**。发布助手 Skill 已作为内置种子包 `seeds/agenthub-publisher/` 提供。
> 目的：支撑“用户在 WebUI 里让 Agent 开发出配置包后，由专门的打包发布 Agent 校验并发布到 AgentHUB，必要时再生成 .apkg 加密分发版”的完整链路。
> 相关：[docs/05-webui-integration.md](./05-webui-integration.md)、`../pi-web-0851/external-skills/apkg-pack/SKILL.md`（只读参考）、`../apkg-publisher/README.md`、`../apkg-publisher/publisher.go`。

## 1. 结论

**可以，而且建议拆成三层：**

| 层 | 承担什么 | 不该承担什么 |
|---|---|---|
| **AgentHUB MCP Server** | 暴露原子、确定性的能力：搜索、查看、校验、预览、发布、改展示信息、导出 zip、可选 apkg release；鉴权、审计、版本/名称保护在这里 | 不写自然语言工作流；不把“要不要发布”交给工具自动决定 |
| **发布 Skill（`agenthub-publisher` 等）** | 教 Agent 如何组装/检查 `.pi/bundle.json` 与技能，何时调用哪个 MCP 工具，校验失败怎么修，什么时候必须停下来让用户确认，发布后如何汇报 | 不直接嵌 token、不执行 `apkg-publisher seal/open`、不绕过 AgentHUB 校验 |
| **发布 Agent（Agents包）** | 一个带上述 Skill 的配置包/Agent，用户通过 WebUI 会话让它“打包并发布当前项目” | 不内置用户私钥/平台 Key，不替用户做未确认的公开操作 |

**apkg 的定位：发布链路里的可选加密分发后端，不是 AgentHUB 规范/目录/发布流程的替代品。**

```text
用户项目 / 会话
   │ Agent 生成/修改配置
   ▼
发布 Skill（流程/SOP） ── 调工具 ──▶ AgentHUB MCP Server
                                        │ 校验（同一套 validator）
                                        │ preview → 用户确认 → publish
                                        ▼
                               AgentHUB 普通配置包（canonical zip / 版本 / 广场）
                                        │ 需要加密/许可分发时（管理员/发布者显式发起）
                                        ▼
                               apkg-publisher serve HTTP API（/api/inspect → /api/pack → /api/output）
                                        │ 生成 .apkg（接收方公钥/客户/许可/硬化由发布方工作台固定）
                                        ▼
                               AgentHUB 记录 release 元数据 + 不透明 .apkg 下载
```

## 2. 最终用户操作流程（示例）

1. 用户在 WebUI 会话里说：“把当前项目做成一个 Agents包，检查通过后发布到 AgentHUB，版本 1.0.0。”
2. Agent（装/启用发布 Skill）在项目里检查或补全：
   - `.pi/bundle.json`（`name`、`title`、`description`、`version`、`tags`、`whenToUse`、`prompts`、`installTarget` 等）
   - `.pi/skills/<name>/SKILL.md`、`.pi/agents/*.md`、`.pi/prompts/*.md`、`.pi/mcp.json`、`AGENTS.md`、`readme.md`
3. Agent 调 MCP `agenthub_preview_publish`（上传 zip 或目录，见 §3 输入方式）→ 得到 `importId`、`validation`、`draft`、`existingPackage`、`canPublish`。
4. 若 `validation.ok=false`，按 `details.issues` 修复并重新 preview；若有 warnings/unsupported，向用户逐项说明，不能悄悄忽略。
5. Agent 向用户展示：名称/版本/标题/简介/技能列表/校验结果/将公开到 AgentHUB（以及是否已有同名包），**明确询问确认发布**。
6. 用户确认后，Agent 调 MCP `agenthub_publish_package(importId, ...)` → 返回包名、版本、详情 URL；Agent 汇报链接与下一步（安装/分享）。
7. 后续修改：提高 `version` 后再走 preview → 确认 → publish；只改展示信息用 `agenthub_update_package_meta`。
8. 如果用户要“加密发布给客户”而不是公开分享：走 §5 的 apkg release 流程（单独确认 recipient/客户/许可/硬化选项）。

## 3. MCP 工具清单（建议）

> 工具命名带 `agenthub_` 前缀；实现时应使用 MCP 官方 SDK 定义 inputSchema 与结构化输出；只返回确定性结果与已有错误码。只读工具与写工具分开。

### 3.1 只读 / 校验

| 工具 | 作用 | 输入 | 输出 |
|---|---|---|---|
| `agenthub_search_packages` | 搜公开 Agents包 | `query`, `category?`, `tag?`, `sort?`, `limit?` | 同 `GET /api/v1/search` 的 items 摘要（名称/标题/图标/分类/作者/official/统计/标签/skills/whenToUse） |
| `agenthub_get_package` | 查看详情、README、版本与文件列表 | `name`, `version?` | package 元数据、版本列表、README 节选、skills/prompts、validation 摘要 |
| `agenthub_list_my_packages` | 当前身份发布的包 | — | 自己的包列表（含版本/状态/统计） |
| `agenthub_validate_bundle` | 只校验不落暂存 | `zipBase64` 或允许的本地 `path`（服务端 MCP 时） | `validation` 报告 + 识别到的包摘要 |

### 3.2 发布（写，必须人工确认）

| 工具 | 作用 | 输入 | 输出 / 约束 |
|---|---|---|---|
| `agenthub_preview_publish` | 上传暂存并校验 | `zipBase64`（≤ 工具上限，建议 20MB 内；或 MCP server 同机时的 `zipPath`）、`filename?` | `importId`, `validation`, `draft`, `suggestions`, `existingPackage`, `canPublish`；**不发布** |
| `agenthub_publish_package` | 正式发布暂存结果 | `importId`, `title?`, `description?`, `tags?`, `category?`, `icon?`, `version?` | 201 对应的 package/version/url；校验失败 422、名称占用 403、版本冲突 409 等原样结构化返回 |
| `agenthub_update_package_meta` | 更新展示覆盖 | `name`, 可选展示字段 | 更新后的 package 视图；仅作者/管理员 |
| `agenthub_export_bundle` | 导出规范 zip（给 apkg 或下载） | `name`, `version` | base64 或临时下载路径/URL；受 token/权限控制 |
| `agenthub_get_categories` | 分类/图标/计数 | — | 同 `/api/v1/categories`（可选） |

### 3.3 可选（管理员/发布机器）

| 工具 | 作用 |
|---|---|
| `agenthub_create_apkg_release` | 对已发布版本调用配置好的 apkg-publisher serve，生成并登记 `.apkg` release；管理员/发布 service token 才可用，接收方/客户由 apkg server 配置决定，不暴露私钥 |
| `agenthub_list_package_releases` | 查看某版本可用的 `.apkg` release 与下载信息（以后） |

### 3.4 输入方式的关键点（zip/目录）

- MCP server 如果和 Agent 在同一工作环境（如用户本机 pi-web / 本地容器），可直接提供 `zipPath`/`sourceDir`，由 MCP server 自己安全打包或读取；但远程 Agent（sandbox/SSH/local-machine）访问不到 AgentHUB 主机路径时，必须用 `zipBase64` 或**上传票据**。
- 推荐实现顺序：
  1. 先支持 `zipBase64`（发布包一般很小；建议限制 20–32MB，超出返回明确错误）；
  2. MCP server 同机部署时再加只读白名单根目录的 `zipPath`；
  3. 大包场景再考虑预签名上传/两段式 upload，不把大文件塞进模型上下文。
- Skill 应指导 Agent 用工作区里的 `zip`/脚本把包打成 zip（排除 `.git`、`node_modules`、密钥/`.env`、临时文件），或让 MCP server 在允许时直接读取目录。

## 4. 发布 Skill 与发布 Agent 的设计

### 4.1 Skill 文件结构建议

未来可作为 AgentHUB 内置种子（例如 `seeds/agenthub-publisher/`）或用户自己的配置包：

```text
seeds/agenthub-publisher/
  .pi/bundle.json                      # name: agenthub-publisher, title: Agent 打包发布助手 ...
  .pi/skills/agenthub-publish/
    SKILL.md                           # 打包、校验、确认、发布的主流程
    references/
      bundle-checklist.md              # .pi/bundle.json / 路径/凭据/MCP/技能检查清单
      mcp-tools.md                     # 当前可用的 agenthub_* MCP 工具与返回字段
  .pi/skills/apkg-release/
    SKILL.md                           # 可选：需要加密分发时，说明 apkg release 流程（不操作私钥）
  readme.md
```

- `.pi/mcp.json` 是否放进包：
  - **不要把带密钥的 MCP 配置放进共享配置包**；配置应由 pi-web 的用户级/部署级 MCP 设置或管理员覆盖提供。
  - 可以在包里放一个**例子/文档**说明需要的 MCP 服务名与工具前缀；实际 `mcpServers` 配置在部署侧（见 §4.3）。
  - 如果 AgentHUB MCP 以 stdio 命令安装，配置示例（由用户/管理员填 env，不入包）：
    ```json
    {
      "mcpServers": {
        "agenthub": {
          "command": "node",
          "args": ["/opt/agenthub/dist/mcp-server.js"],
          "env": {
            "AGENTHUB_URL": "http://127.0.0.1:8791",
            "AGENTHUB_PLATFORM_API_KEY": "${AGENTHUB_PLATFORM_API_KEY}",
            "AGENTHUB_API_TOKEN": "${AGENTHUB_API_TOKEN}"
          }
        }
      }
    }
    ```
    （最终字段以 MCP server 实现为准；`AGENTHUB_API_TOKEN` 只给管理员/团队发布场景，普通用户用平台 Key 交换。）

### 4.2 SKILL.md 的核心规则（必须写死）

1. **先看后发布**：必须先调用 `agenthub_preview_publish`（或 validate）并向用户展示结果；不得直接调用 publish。
2. **人工确认**：发布前必须获得用户明确确认；确认内容包含包名、版本、标题、简介、将公开给所有用户、是否覆盖新版本、发现的 warnings/unsupported。
3. **不编造**：不得凭空编造 `name/title/version`；缺 `.pi/bundle.json` 或字段时先补全并让用户确认。
4. **不碰密钥**：不把 `.env`、`auth.json`、`ssh.json`、私钥、平台 `sk_` 放入包；发现敏感文件先移除并报告。
5. **不改名冲突**：名称被官方/他人占用时，提示用户改名或提高版本；不要尝试绕过 403/409。
6. **修复后复验**：每次修改后重新 preview/validate；不能跳过 errors 发布。
7. **apkg 例外**：只有用户明确要求加密/许可分发时才走 apkg release；不运行 `apkg-publisher seal` / `identity`，不读取/复制私钥文件。
8. **结果真实**：发布成功返回 AgentHUB 真实 URL 与版本；失败原样反馈结构化错误，不谎称成功。

### 4.3 身份与 MCP 配置（比工具本身更关键）

**现有凭证现状（2026-12-18）：**

- `AGENTHUB_API_TOKEN` 是全权管理员服务 token（可访问 imports/connections/runs/audit 等）。**不能**把这个 token 作为普通用户发布 Agent 的凭证，也不能写入共享配置包。
- 面向用户发布需要用户身份：已有 `POST /api/v1/auth/exchange`（用平台 API Key `sk_...` 换 `agenthub_sid` 会话，见 docs/05 §3.2）。

**建议的 MCP 部署/鉴权路线：**

1. **第一阶段（stdio MCP，管理员/内网试点）**
   - AgentHUB 提供命令 `agenthub mcp`（stdio JSON-RPC，基于官方 MCP SDK）。
   - env：`AGENTHUB_URL` + `AGENTHUB_PLATFORM_API_KEY`（用户平台 Key，MCP server 内部调 `/api/v1/auth/exchange` 换会话并缓存）或 `AGENTHUB_API_TOKEN`（仅管理员/团队发布服务）。
   - pi-web 的 MCP 配置（用户级或项目级）启动它；**凭据配置在 pi-web 的用户/部署 MCP 设置里**，不随包分发。
   - 限制：如果 Agent 会话跑在 sandbox/SSH 等远程环境，stdio MCP 进程通常运行在 pi-web 的 MCP host 位置，需要 pi-web 侧保证路径/网络可达；否则用 HTTP MCP。
2. **第二阶段（HTTP MCP，推荐给多用户 WebUI）**
   - AgentHUB 增加 MCP over Streamable HTTP 端点（如 `/mcp`），支持 `Authorization: Bearer <平台 API Key / AgentHUB 用户 token>`；每次请求解析为具体用户（调平台 `/auth/me` 或 exchange），审计 actor=用户。
   - pi-web 的用户级/部署级 MCP 配置指向 `http://<agenthub>/mcp`；或 pi-web BFF 代理并在服务端注入当前用户平台 Key/会话，浏览器永远看不到 Key。
   - 这样任何安装了发布 Skill 的普通用户都能用同一个 Agent 包，按各自身份发布，无需在包里放任何凭据。
3. **长期：细粒度 scoped token**
   - 若需给非平台客户端或 CI 发 token，建议 AgentHUB 增加用户级 API token，仅允许 `packages:read`、`packages:preview`、`packages:publish`、`packages:meta`、`packages:like/install` 等，不授予 admin/connections/runs/audit 权限，并支持吊销。

## 5. apkg-publisher 如何融入 AgentHUB 流程

### 5.1 现有 apkg-pack Skill 的定位

- `pi-web-0851/external-skills/apkg-pack/SKILL.md`（用户未跟踪工作树文件，本次未修改）已经是一个正确边界的雏形：
  - **只调 `apkg-publisher serve` HTTP API**（`/api/inspect`、`/api/pack`、`/api/output`、`/api/config`），不运行二进制、不实现加密；
  - 发布方工作台启动时固定 `--recipient`（接收方公钥）、`--customer`（客户标识/水印）、`--out-dir`；
  - 支持 `harden`、`python-bytecode`、`compile-python`、`watermark-md`、`expiresAt`/`maxImports` 等参数。
- 目前它的输入是本地 project/zip，输出本地 `.apkg`；和 AgentHUB 的目录/发布/下载链路还没有接起来。可以把它保留为 **apkg-release 子技能**，或把它的 HTTP 调用逻辑收进 AgentHUB 服务端。

### 5.2 建议的融合方式（分层）

**不要把加密逻辑搬进 AgentHUB/Agent；让 AgentHUB 编排 apkg-publisher serve。**

1. **普通发布（默认，所有人）**
   - Agent 打包 canonical bundle zip → MCP preview/publish → AgentHUB 广场/版本管理；下载就是普通 zip（可公开、可分享）。
   - 无需 apkg，不涉及任何客户/许可密钥。
2. **加密/许可发布（管理员或授权发布者，显式触发）**
   - AgentHUB 新增管理员 API / MCP 工具（或独立发布工作流）：
     1. 从已发布版本导出 canonical zip（内部用 `exportVersionZip` 或 artifact）；
     2. 调 `apkg-publisher serve`：
        - `POST /api/inspect` `{ zipBase64, zipFileName }` 检查包身份/警告；
        - `POST /api/pack` `{ zipBase64, zipFileName, name?, title?, version?, expiresAt?, maxImports?, harden?, pythonBytecode?, pythonCompile?, stripPythonDocstrings?, watermarkMd? }`；
        - `GET /api/output?name=<fileName>` 拉回 `.apkg` 字节；
     3. 把 `.apkg` 存为**不透明 release artifact**（如 `data/releases/<sha256>/<fileName>`），在 DB 记录 `package_name/version`、`sha256`、`fingerprint`、`recipient`、`customer/buyer`、`license`（expiresAt/maxImports）、`options`、`createdBy`、`createdAt`；
     4. 提供管理员下载/后续在 WebUI 展示“加密版下载”；**AgentHUB 不解密 `.apkg`、不读私钥**。
   - 配置：AgentHUB env `AGENTHUB_APKG_URL=http://127.0.0.1:8790`（仅回环/内网）；apkg-publisher serve 固定 `--recipient`/`--customer`/`--out-dir`，AgentHUB 只传 pub 允许的 pack 参数，**不传 `--recipient` 路径、不传 `--identity`、不调用 `seal`**。
   - 私钥/`identity new`/`seal` 仍只在打包机人工管理；可以保留 `seal` 作为签名/打包机人工步骤，不放进 AgentHUB MCP。
   - **不要让 MCP 工具接受任意 argv / shell 命令**；如果走 CLI 调用 `apkg-publisher pack`，也只能由服务端用固定可执行文件 + 白名单参数 + `spawn` 参数数组实现，不过更推荐走 `serve` HTTP API（与现有 apkg-pack 一致，且便于部署在打包机）。
3. **可选：`apkg-pack` Skill 作为发布 Agent 的第二个 Skill**
   - 当发布环境本身有 apkg-publisher serve（或 SSH 隧道到打包机）时，Agent 可先通过 `agenthub_export_bundle` 拿到 zip，再用 `apkg-pack` Skill 打包，最后把 `.apkg` 作为 release 上传/交付（若 AgentHUB 支持 release artifact 上传，管理员校验 sha256/明文头；不下载解密）。
   - 如果用户只需要内部公开分享，默认不安装/不使用 apkg 子技能，避免误把内部包加密或诱导 Agent 接触发布方密钥。

### 5.3 关于 `SKILL.md`/`AGENTS.md` 等进入模型的明文

延续 `apkg-pack` 的边界说明：`.apkg` 保护的是分发文件和静态落盘；技能/说明文档进入模型上下文时仍是明文；`seal` 不能防服务器拥有者/root 提取。发布 Agent 的文案与验收不应宣称“不可解密”。

### 5.4 可选的 AgentHUB apkg release 数据模型（实现时）

```text
PackageRelease {
  id, packageName, version,
  kind: "apkg",
  fileName, sha256, bytes, fingerprint, recipient, customer, buyer?,
  license: { expiresAt?, maxImports? },
  options: { harden, pythonBytecode, pythonCompile, stripPythonDocstrings, watermarkMd },
  artifactRef, createdBy, createdAt
}
```

- 管理接口草案：
  - `POST /api/v1/packages/:name/versions/:version/apkg-releases`（admin/release）→ 调 apkg serve，返回 release 元数据；
  - `GET /api/v1/packages/:name/versions/:version/apkg-releases`（admin 或授权可见）；
  - `GET /api/v1/apkg-releases/:id/download`（受控下载 `.apkg`）。
- MCP：`agenthub_create_apkg_release` / `agenthub_list_package_releases`（仅服务/admin token；不代表普通用户）。

## 6. 安全与权限要点

- **不要把全权 `AGENTHUB_API_TOKEN` 给普通发布 Agent/用户**；普通用户必须走平台 Key exchange 或受限 scoped token。服务 token 只给管理员/团队发布 Agent。
- 发布必须“preview → 用户确认 → publish”；Skill 里明确禁止自动发布；MCP server 可要求 publish 调用带 `importId`（必须来自 preview）且记录审计 actor/IP。
- 校验是权威：MCP 的 preview 与 HTTP publish 使用同一套 `validateBundleDraft`；Agent 只能修文件/提议元数据，不能跳过校验。
- 不把平台 Key、`sk_`、`.env`、私钥写入 zip、SKILL.md、Prompt 或 MCP 参数日志；MCP server 日志要脱敏。
- AgentHUB MCP 工具只暴露包相关能力；**不要**把 connections/runs/fix-proposals/audit 等管理接口暴露给普通用户 MCP 工具（如需要单独 admin MCP scope）。
- apkg：AgentHUB 只持有接收方公钥（由 apkg-publisher serve 固定）；`identity` 私钥/`seal` 只在打包机；不向 Agent 暴露 shell/argv 执行。
- apkg release 文件下载要鉴权/审计；许可/客户/有效期字段由发布方控制，不信任 LLM 自由生成的值。
- 共享 Agent 配置包里不要硬编码 `mcpServers` 密钥/真实内网地址（示例可给占位符）；MCP 连接配置由用户/部署管理员提供。

## 7. 分阶段落地建议

| 阶段 | 内容 | 前置/产出 |
|---|---|---|
| **Phase 1 — MCP Server（只读+校验）** | AgentHUB 增加 `agenthub mcp`（stdio MCP），实现 `search/get_package/list_my_packages/validate/preview_publish`；调用现有 `HubService` 或 HTTP API；支持 `AGENTHUB_PLATFORM_API_KEY` 换会话；单元测试用 MCP client 跑通 | 无需改 pi-web；可先用服务 token/平台 Key 本机测试 |
| **Phase 2 — MCP 写工具 + Skill/发布 Agent** | 增加 `publish_package/update_package_meta/export_bundle`；编写 `agenthub-publisher` Skill 与种子 bundle；在 pi-web 配置 MCP server 并实机走通“生成/校验/预览/确认/发布” | 普通用户发布需 pi-web 给 MCP server 注入用户平台 Key（用户级 MCP 配置或 HTTP MCP） |
| **Phase 3 — HTTP MCP + 用户身份桥接** | AgentHUB 暴露 `/mcp`（Streamable HTTP）+ Bearer（平台 Key/用户 token）；pi-web BFF/MCP 接入时按当前用户注入凭证；必要时增加 scoped token | 多用户 WebUI 推荐路线 |
| **Phase 4 — apkg release** | AgentHUB 管理员 API/MCP 工具调用 apkg-publisher serve，登记并下载 `.apkg` release；复用/改写 `apkg-pack` Skill 为可选子技能；联调打包机/加密身份 | 私钥仍只在打包机；不改 `apkg-publisher` 加密核心 |

## 8. 仍待用户确认的决策

1. 发布 Agent 第一版是只给管理员/团队发布使用（可用 `AGENTHUB_API_TOKEN`），还是要直接让普通用户使用（需要 pi-web 注入用户平台 Key / HTTP MCP / scoped token）？
2. MCP server 第一版定位为 stdio（简单、pi-web 配置 MCP 命令）还是直接 HTTP（多用户、远程 sandbox 更自然）？建议先 stdio 验证流程，再补 HTTP。
3. apkg 加密 release 是否只允许管理员/发布负责人触发，还是允许特定用户可以给自己的包生成？建议管理员/授权发布者，普通用户仅发布普通 Agents包。
4. 是否把现有 `external-skills/apkg-pack` 保留在打包机独立使用，还是改造成 AgentHUB 发布 Agent 的可选子 Skill（需要用户决定后再复制/重写它，当前未改该文件）。


---

## 9. 已实现方案（2026-12-18）

用户拍板后的实际落地与上文提案的差异：

### 9.1 协议与入口

- **直接做 HTTP MCP（不做 stdio）**：AgentHUB 在 `POST /mcp` 提供 Streamable HTTP（官方 `@modelcontextprotocol/sdk`，无状态、`enableJsonResponse: true`）。`GET/DELETE /mcp` 返回 405。实现位于 `src/mcp/server.ts`。
- **鉴权**：`Authorization: Bearer ahub_...`（AgentHUB 个人访问令牌，用户在 WebUI「我的」里创建/撤销；只存 hash，按创建时角色授权）或 `Authorization: Bearer sk_...` / `X-Platform-API-Key` + `X-Auth-Provider: <providerId>`（平台 API Key，直接向对应身份平台 `/auth/me` 校验，30s 缓存）；`AGENTHUB_API_TOKEN` 仍可用于服务管理员。未认证 401 + `WWW-Authenticate: Bearer realm="agenthub"`，`data.providers` 列出可用身份平台。
- **多身份平台**：见 `docs/05 §9.1`。`accounts` + `external_identities(provider_id, external_user_id)` 规范账号模型；显式多 provider 的 `trustedAdmins` 默认 false；支持同一账号绑定多个平台身份（`/api/v1/auth/link|unlink`）。一个 WebUI BFF 使用平台 Key exchange 时带 `X-Auth-Provider` 即可。

### 9.2 上传：只走 `share_file` URL

- MCP 工具**不接受 `zipBase64`、不接受服务端本地路径**。Agent 先调用 pi-web 内置 `share_file({path})`，拿到 `{ url: "<webui>/api/share/<token>" }`，把 `shareUrl` 传给 `agenthub_validate_bundle` / `agenthub_preview_publish`。
- `src/mcp/share-fetch.ts`：只允许 `AGENTHUB_SHARE_ORIGINS` 列表中的 origin（默认空 = 禁用并返回 `503 share_origin_not_configured`）；路径必须严格匹配 `/api/share/<token>`；`redirect: "manual"` 绝不跟随；20s 超时 + 200MB 上限；错误不携带 URL/token；service 端不记录 share token。
- pi-web 的 share 链接是有次数/时限的（默认 30 分钟/10 次），每次 validate/preview 都会消耗一次下载；Agent 流程应 preview 一次后复用结果。需要 pi-web 配置正确「对外访问地址」/`PI_WEB_PUBLIC_URL` 且 AgentHUB 可访问。

### 9.3 两类 Agents 包与「加密后禁止导出明文」

- 包类型 `plain`（普通明文 zip）或 `apkg`（加密 APKG 包），存于 `package_meta.package_type` 与 `package_versions.package_type`；同一包后续版本必须保持相同类型（`409 package_type_mismatch`）。
- **明文 zip → APKG**：`preview` 带 `packageType=apkg` + `apkgOptions`；publish 时 AgentHUB 服务端调用完整版 `apkg-publisher pack`（`src/apkg/apkg.ts` `BinaryApkgBackend`）生成 `.apkg`。只用固定 argv 数组、`shell:false`、超时/输出限制、临时目录用完即删；明文 zip **不写入 `data/artifacts/`**，只存 `.apkg` 到 `data/apkg-artifacts/<sha256>.apkg`。
- **直接上传 `.apkg`**：自动识别 APKG2 魔数，只解析明文 header（不加密、不解密、不需要打包二进制），保存密文与头部元数据；版本号锁定（`400 version_locked`），展示标题/简介/标签可覆盖。
- **配置**：`AGENTHUB_APKG_BIN`（完整发布方版，非 runtime）、`AGENTHUB_APKG_RECIPIENT`（接收方公钥 JSON）、`AGENTHUB_APKG_CUSTOMER`（固定 buyer/水印）、`AGENTHUB_APKG_TOOL`（可选 `--apkg-tool`）、`AGENTHUB_APKG_TIMEOUT_MS`。AgentHUB 不运行 `seal`/`identity`/`open`，不读取私钥。
- **禁止明文导出/预览**：对 APKG 版本，`files/*` 返回 `403 encrypted_package`；版本详情 `files: []`、`filesWithheld: true`；单包 `export` 与 MCP `agenthub_export_bundle` 返回 `.apkg`；多包导出只放 `.apkg` 不进 `.pi/**`。
- **为什么不走 `apkg-publisher serve`**：用户要求把服务端二进制封装进 AgentHUB 流程、不要来回跳转；这里直接由 AgentHUB 以固定参数调用完整版二进制 `pack`，比在部署里额外常驻一个回环工作台更直接。`external-skills/apkg-pack` 仍可独立用于打包机人工场景，不再是 AgentHUB 流程必需。
- 原来的「apkg release 独立表/接口 / `agenthub_create_apkg_release`」**不采用**：包类型本身就是发布契约，用户在 preview/publish 时选择 `packageType` 即可。

### 9.4 MCP 工具（已实现）

`agenthub_whoami`、`agenthub_search_packages`、`agenthub_list_categories`、`agenthub_get_package`、`agenthub_list_my_packages`、`agenthub_validate_bundle`、`agenthub_preview_publish`、`agenthub_publish_package`、`agenthub_update_package_meta`、`agenthub_export_bundle`。输入/输出字段见 `docs/05 §9.3`。

### 9.5 仍未做

- 内置 `agenthub-publisher` 发布助手种子包已提供（`seeds/agenthub-publisher/`，技能 `agenthub-publish`；工作流：`share_file` → `validate`/`preview` → 用户确认 → `publish`）。仍需部署侧在 pi-web 配置 HTTP MCP 与用户凭据注入。
- WebUI 侧自动按当前用户注入 MCP 凭据/代理（需 pi-web 侧实现；`docs/05` 已给出契约）。
- `apkg-publisher` 真实二进制经 AgentHUB 的端到端自动化测试（单元测试用可注入假 backend；真实二进制需在部署环境手工/集成验证）。


### 9.6 部署拓扑修订（2026-12-18 用户确认）

后续 WebUI 与 AgentHUB 以**一一对应、共同部署**为主：每个 AgentHUB 复用自己 WebUI 所使用的平台身份，默认单平台配置即可；§9.1 所述多身份平台与账号绑定保留为可选兼容能力。多个 AgentHUB 之间的内容同步/镜像不纳入当前阶段，后置到路线图 Phase 4（见 `docs/decisions/0004-one-hub-per-webui.md`）。
