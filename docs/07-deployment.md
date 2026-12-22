# 生产部署与运维（AgentHUB）

> 最后核对：2026-12-22（对应 `0.3.0` / `dev`）。
> 拓扑决策见 `docs/decisions/0004-one-hub-per-webui.md`：**默认一个 WebUI ↔ 一个 AgentHUB，同机部署并复用该 WebUI 的平台身份**；不共享 `data/` 目录，不走反向代理暴露内部端口。
> `.apkg` 目前**只支持单接收方**：接收方身份（公钥）与对应的已 seal 解密运行版由发布方统一维护，在 pi-web 侧解密。

## 1. 推荐拓扑（同机部署）

```text
浏览器 ──TLS──▶ 反向代理（可选）
                   ├─ /             → pi-web (:30141)
                   └─ ...           → 平台 / 其它服务
pi-web 进程 ──HTTP 127.0.0.1:8791──▶ AgentHUB（Node，绑定 127.0.0.1）
AgentHUB ──HTTP 127.0.0.1:3000──▶ sandbox-platform /api/v1/auth/*
AgentHUB ──spawn 固定 argv──▶ apkg-publisher（完整发布方版，服务端打包）
pi-web ──spawn──▶ apkg-publisher（客户运行版，导入时解密）
```

- AgentHUB 只在 `127.0.0.1` 监听，不直接暴露公网；需要远程调试用 SSH 隧道。
- **单平台身份**：使用 `AGENTHUB_PLATFORM_URL=http://127.0.0.1:3000`、`AGENTHUB_PLATFORM_PUBLIC_URL=<平台公开地址>`。平台 admin 视为 AgentHUB admin（单平台默认 `trustedAdmins: true`）。需要多平台时才配置 `AGENTHUB_AUTH_PROVIDERS(_FILE)`，显式多平台默认不信任平台 admin。
- WebUI BFF 需要能访问 `AGENTHUB_URL=http://127.0.0.1:8791` 和同一个 `AGENTHUB_API_TOKEN`（仅服务端，不能出现在浏览器）。
- `AGENTHUB_SHARE_ORIGINS` 必须是 pi-web 生成 `share_file` 链接的对外 origin（与 pi-web 的 `PI_WEB_PUBLIC_URL` 一致的 scheme+host+port），例如 `http://127.0.0.1:30141` 或 `https://webui.example.com`。多个 origin 用逗号分隔；不要配置通配符。

## 2. 环境变量

完整模板见仓库根 `.env.example`，生产必看项：

| 变量 | 建议/说明 |
|---|---|
| `AGENTHUB_HOST` / `AGENTHUB_PORT` | `127.0.0.1` / `8791`（保持回环监听） |
| `AGENTHUB_DATA_DIR` | 持久化目录，如 `/var/lib/agenthub`（内含 SQLite、artifacts、apkg-artifacts；`staging/` 可清理） |
| `AGENTHUB_MASTER_KEY` | 连接 API Key 加密主密钥，随机 ≥32 字节；丢失后已有 Connection 密钥无法解密；**不要提交/打印** |
| `AGENTHUB_API_TOKEN` | 服务间 Bearer token（WebUI BFF 使用，同时具备管理权限，需与 pi-web 配置一致）；可留空只靠会话/个人令牌，但 BFF 服务调用需要 |
| `AGENTHUB_PLATFORM_URL` / `PUBLIC_URL` | 平台内网地址 / 对外登录注册地址；默认 `http://127.0.0.1:3000` |
| `AGENTHUB_AUTH_DISABLED` | 生产**必须为 `0`** |
| `AGENTHUB_COOKIE_SECURE` | 对外 HTTPS 时设为 `1` |
| `AGENTHUB_SHARE_ORIGINS` | pi-web 的对外 origin（share_file 拉取白名单）；不配置时 MCP 上传预览不可用 |
| `AGENTHUB_AUDIT_RETENTION_DAYS` | 可选，启动时清理早于 N 天的审计事件（默认 0 = 保留；备份/合规要求自行确定） |
| `AGENTHUB_IMPORT_ROOTS` | 管理员按目录路径导入的允许根目录；生产建议留空，仅用 zip/`.apkg` 上传 |
| `AGENTHUB_APKG_BIN` | 完整发布方版 `apkg-publisher` 路径（含 `pack`，**不是**客户 runtime 版）；也可放 `<dataDir>/bin/apkg-publisher` |
| `AGENTHUB_APKG_RECIPIENT` | 接收方公钥 JSON（`apkg-publisher identity new --public-out` 生成的 `apkg-recipient.json`；不含私钥） |
| `AGENTHUB_APKG_CUSTOMER` | 固定客户/水印标识（`--buyer`；配置后 `watermarkMd` 才可用） |
| `AGENTHUB_APKG_TOOL` | 可选：客户运行版 `apkg-publisher` 路径，作为 `--apkg-tool` 打进含 Python 的包 runtime |
| `AGENTHUB_APKG_TIMEOUT_MS` | 打包超时，默认 `300000` |

`.env.example` 不是自动加载文件：用 systemd `EnvironmentFile=`、进程管理器或 shell `export` 注入。**不要把真实值写入仓库或提交。**

## 3. APKG 单接收方运营流程

1. 在**发布方打包机**生成接收方身份（只做一次）：
   ```bash
   ./apkg-publisher identity new \
     --out <安全密钥库>/publisher-identity.json \
     --public-out <分发目录>/apkg-recipient.json
   ```
2. 用客户运行版 + `seal` 生成对应 pi-web 的解密二进制（私钥封进二进制，不复制私钥到服务器）：
   ```bash
   ./apkg-publisher seal --in apkg-publisher-runtime \
     --identity <安全密钥库>/publisher-identity.json \
     --out <部署目录>/bin/apkg-publisher --public-out apkg-recipient.json
   ```
3. 部署到 AgentHUB：
   - `AGENTHUB_APKG_BIN=<完整发布方版路径>`（完整版含 `pack`；建议放在 `<dataDir>/bin/` 或 `/opt/agenthub/bin/`，文件权限 `750`）
   - `AGENTHUB_APKG_RECIPIENT=<apkg-recipient.json 路径>`（公钥）
   - `AGENTHUB_APKG_CUSTOMER=<客户标识>`
   - 可选 `AGENTHUB_APKG_TOOL=<客户运行版路径>`（需要把解密组件打进包内 Python runtime 时）
   - 发布方**私钥**留在密钥库/打包机，不进 AgentHUB、不进配置包、不进日志。
4. 部署到 pi-web：放好同一接收方的已 seal 运行版及 `apkg-recipient.json`（`PI_WEB_APKG_TOOL` / `<dataDir>/bin/apkg-publisher` / `PI_WEB_APKG_RECIPIENT` 等，见 pi-web 文档）。生产不要设置 `PI_WEB_APKG_IDENTITY`。
5. 如需升级接收方身份：一客户一身份；升级 pi-web 运行版用同一身份重新 seal；不要复用/泄露私钥。
6. 边界：AgentHUB 只调用固定 argv 的 `pack`，不执行 `seal/open/identity`，不读私钥、不解密 `.apkg`；服务端打包时的临时明文 zip 在临时目录用完即删，最终只保存 `data/apkg-artifacts/<sha256>.apkg`。`.apkg` 只保护分发与静态落盘，不防服务器 root/内存 dump；不要把 API Key/数据库口令放进配置包。

## 4. 进程管理（systemd 示例）

仓库提供 `deploy/agenthub.service`：

```ini
[Unit]
Description=AgentHUB
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/agenthub
EnvironmentFile=/etc/agenthub/agenthub.env
ExecStart=/opt/node/bin/node --experimental-strip-types --no-warnings=ExperimentalWarning src/cli.ts serve
Restart=on-failure
RestartSec=3
User=agenthub
Group=agenthub
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

```bash
sudo useradd --system --home /var/lib/agenthub --shell /usr/sbin/nologin agenthub
sudo mkdir -p /opt/agenthub /etc/agenthub /var/lib/agenthub
# 放代码/依赖与 /etc/agenthub/agenthub.env（chmod 600，属主 root:agenthub）
sudo systemctl enable --now agenthub
sudo journalctl -u agenthub -f
```

注意：
- 代码可用 git 同步到 `/opt/agenthub`（含 `package.json`、`package-lock.json`、`src/`、`public/`、`seeds/`、`docs/`），然后 `npm ci --omit=dev`（Node ≥22.19）。本项目无构建步骤，改代码后重启服务即可。
- `AGENTHUB_DATA_DIR` 建议用 `/var/lib/agenthub` 或 `/opt/agenthub/data`（不要放在会被 `git clean` 清掉的位置）；目录属主 `agenthub`。
- 进程管理工具（pm2/nohup/supervisor）同理；确保 `secrets` 仅通过环境变量/600 权限 env 文件注入。

## 5. 健康检查与状态

- `GET /health`（公开）：`{status, name, version, uptimeSeconds, time}`。
- `GET /api/v1/capabilities`（公开）：APKG 服务端打包能力（不暴露路径/私钥）。
- `GET /api/v1/admin/status`（管理员）：版本/运行时长、包/版本/账号/连接/运行/审计计数、审核状态计数、APKG 能力、认证 provider 摘要、share origin 数量、审计保留天数。
- 冒烟：
  ```bash
  curl -fsS http://127.0.0.1:8791/health
  curl -fsS http://127.0.0.1:8791/api/v1/capabilities
  ```
- 启动时 `seedBuiltins()` 会幂等加载/同步 8 个内置种子包并自动写入官方审核（不覆盖人工撤销）；日志会打印 seed 结果和审计清理条数。

## 6. 备份与恢复

数据都在 `AGENTHUB_DATA_DIR`：
- `agenthub.db`（SQLite WAL；还可能有 `-wal`/`-shm`）
- `artifacts/`（明文包 canonical 文件，内容寻址）
- `apkg-artifacts/`（`.apkg` 密文制品，按 sha256 命名）
- 可忽略：`staging/`（临时上传草稿，失败/过期可清理）

推荐备份步骤（服务运行中也可做 SQLite 一致性快照）：
```bash
STAMP=$(date +%Y%m%d-%H%M%S)
DEST=/backup/agenthub-$STAMP
mkdir -p "$DEST"
# Node 内置 sqlite，且不会复制进行中的 WAL 不一致数据
/opt/node/bin/node -e '
  const { DatabaseSync } = require("node:sqlite");
  const [src, dst] = process.argv.slice(1);
  const db = new DatabaseSync(src, { readOnly: true });
  db.exec(`VACUUM INTO '${dst.replaceAll("'\''", "'\'''\''")}'`);
  db.close();
' "$AGENTHUB_DATA_DIR/agenthub.db" "$DEST/agenthub.db"
cp -a "$AGENTHUB_DATA_DIR/artifacts" "$DEST/"
cp -a "$AGENTHUB_DATA_DIR/apkg-artifacts" "$DEST/"
# 可选：把 .env / apkg-recipient.json 单独加密备份，不要与备份放在公开位置
tar -C /backup -czf /backup/agenthub-$STAMP.tar.gz "agenthub-$STAMP"
```
- 恢复：停止服务 → 用备份替换 `AGENTHUB_DATA_DIR` 内容（保留原 `data/` 另存）→ 确认属主/权限 → 启动并检查 `/health`、`/api/v1/admin/status`。
- 恢复后 `AGENTHUB_MASTER_KEY` 必须与备份前一致，否则已保存的 Connection API Key 无法解密。
- 二进制/代码与 `data/` 分开备份；`apkg-publisher` 及私钥/identity 按发布方安全流程备份。

## 7. 升级流程

1. 备份（见上）。
2. 同步新代码到 `/opt/agenthub`（`git pull` 或发布包）；`npm ci --omit=dev`（依赖变化时）。
3. 重启服务；查看日志中的迁移/seed/审计清理信息。
4. 验证 `/health`、`/api/v1/capabilities`、`/api/v1/admin/status`，以及 WebUI BFF 的 `/api/agenthub/config` 与 reviewed feed。
5. 回滚：切回上一版代码 + 备份的 `data/`（注意 schema 升级通常只增列/表；必要时用升级前备份恢复）。

## 8. 与 WebUI 对接清单

- pi-web 侧环境变量：`AGENTHUB_URL=http://127.0.0.1:8791`、`AGENTHUB_API_TOKEN=<与 AgentHUB 相同>`、`PI_WEB_PUBLIC_URL=<对外地址>`；重启 pi-web 后验证 `/api/agenthub/config`、搜索、reviewed feed。
- AgentHUB 侧：`AGENTHUB_SHARE_ORIGINS` 加入 pi-web 的对外 origin；`AGENTHUB_PLATFORM_URL` 指向同机平台。
- 发布路径：用户在 WebUI 会话中由 Agent 调用 `share_file` 拿链接 → AgentHUB MCP `agenthub_preview_publish` → 用户确认 → `agenthub_publish_package`。
- 官方审核：管理员在 AgentHUB 管理台审核最新版本 → WebUI 可经 reviewed feed 直装/更新；直装/更新后 WebUI BFF 可调用 `POST /api/v1/reviewed/packages/:name/install` 回写安装计数（请求带 `source`/`fromVersion` 以便审计）。
- 失败排查先看：`AGENTHUB_SHARE_ORIGINS` 是否与链接 origin 完全一致；pi-web 是否配置了 `PI_WEB_PUBLIC_URL`；`AGENTHUB_APKG_BIN` 是否为完整版而非 runtime；`.apkg` 接收方公钥与 pi-web 解密运行版是否匹配。
