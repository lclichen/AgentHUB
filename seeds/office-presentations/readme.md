# 演示文稿设计（PPT）

内置示例配置包，技能内容来自 ZCode 官方插件 `presentations@0.2.10` 的 `pptx` 技能（作者 Z.ai，Apache-2.0，见 `.pi/skills/pptx/LICENSE.txt`）。

## 包含

- `.pi/skills/pptx/SKILL.md` 及 `env_setup/`：六大工作流（新建/改版/读取/转换/渲染/视觉审查）。
- `.pi/scripts/zcode_libreoffice.py` 与 `libreoffice-profile/`：Office 转换/重算辅助脚本（技能内以 `../../scripts/` 相对引用）。

## 运行依赖

- Python 3.9+；技能按需使用 `python-pptx`、`pptxgenjs`（Node）等库，首次使用会引导安装。
- LibreOffice（可选，用于导出 PDF/重算）、Poppler（可选，`pdftoppm` 做逐页 PNG 预览）。
- 原技能中的 `zcode-python` 在 pi-web 环境不存在时会回退到 `python3`。

## 未打包

- ZCode 的 PPT 侧栏查看器（MCP 面板）未打包；本包聚焦可移植的产生/修改/渲染技能。
