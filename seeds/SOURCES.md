# 内置示例配置包来源与许可

这些 bundle 仅作为 AgentHUB 搜索/演示的种子配置包。来源均为本机已安装的 ZCode 官方插件缓存（`zcode-plugins-official`），或 AgentHUB 自建。

| Bundle | 来源 | 许可 | 说明 |
|---|---|---|---|
| `office-presentations` | ZCode 官方 `presentations@0.2.10` → `skills/pptx` + `scripts/` | Apache-2.0（`LICENSE.txt`） | 未打包 ZCode 侧栏 MCP 查看器 |
| `office-spreadsheets` | ZCode 官方 `spreadsheets@0.2.10` → `skills/xlsx` + `scripts/` | Apache-2.0（`LICENSE.txt`） | 未打包 ZCode 侧栏 MCP 查看器 |
| `office-documents` | ZCode 官方 `documents@0.2.10` → `skills/docx` + `scripts/` | Apache-2.0（`LICENSE.txt`） | 未打包 ZCode 侧栏 MCP 查看器 |
| `pdf-toolkit` | ZCode 官方 `pdf@0.2.11` → `skills/pdf` + `scripts/` | Apache-2.0（`LICENSE.txt`） | 未打包侧栏 MCP 查看器/图片搜索 MCP |
| `skill-creator` | ZCode 官方 `skill-creator@0.1.0` | MIT（插件 manifest 声明） | `SOURCE.md` 随技能附带 |
| `web-ui-tester` | ZCode 官方 `browser-use@0.5.3` → `skills/web-gui-tester` | MIT（插件 manifest 声明） | `SOURCE.md` 随技能附带 |
| `bundle-reviewer` | AgentHUB 自建 | 内部示例 | 校验/修复配置包 |
| `agenthub-publisher` | AgentHUB 自建 | 内部示例 | 发布助手技能：通过 HTTP MCP + share_file 校验/预览/发布（普通 zip / 加密 APKG） |

技能运行所需 Python/Node/LibreOffice 等依赖不在包内安装，请查看各 bundle `readme.md`。

注：office/pdf 技能的 `SKILL.md` frontmatter 写有 `license: Proprietary`，而随技能附带的 `LICENSE.txt` 内容为 Apache-2.0；对外再分发前建议向来源方确认许可。
