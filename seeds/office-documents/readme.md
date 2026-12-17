# Word 文档写作（DOCX）

内置示例配置包，技能内容来自 ZCode 官方插件 `documents@0.2.10` 的 `docx` 技能（作者 Z.ai，Apache-2.0，见 `.pi/skills/docx/LICENSE.txt`）。

## 包含

- `.pi/skills/docx/`：SKILL.md、场景/路由/参考文档、文档处理 Python 脚本与模板、`env_setup/`。
- `.pi/scripts/zcode_libreoffice.py` 与 `libreoffice-profile/`：Office 转换/重算辅助脚本。

## 运行依赖

- Python 3.9+；python-docx 等依赖按技能说明安装。
- LibreOffice（可选，用于 DOCX 转 PDF/格式重算）。
- 原技能中的 `zcode-python` 在 pi-web 环境不存在时会回退到 `python3`。

## 未打包

- ZCode 的 Word 侧栏查看器（MCP 面板）未打包。
