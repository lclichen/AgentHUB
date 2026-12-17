# 电子表格分析（Excel）

内置示例配置包，技能内容来自 ZCode 官方插件 `spreadsheets@0.2.10` 的 `xlsx` 技能（作者 Z.ai，Apache-2.0，见 `.pi/skills/xlsx/LICENSE.txt`）。

## 包含

- `.pi/skills/xlsx/`：SKILL.md、场景/引擎参考、`xlsx.py` 与模板、`env_setup/` 环境检查脚本。
- `.pi/scripts/zcode_libreoffice.py` 与 `libreoffice-profile/`：Office 转换/重算辅助脚本。

## 运行依赖

- Python 3.9+；`openpyxl` 等 Python 包按技能说明安装。
- LibreOffice（可选，用于公式重算/格式转换）。
- 原技能中的 `zcode-python` 在 pi-web 环境不存在时会回退到 `python3`。

## 未打包

- ZCode 的电子表格侧栏查看器（MCP 面板）未打包。
