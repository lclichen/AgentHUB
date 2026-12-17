# PDF 制作与处理

内置示例配置包，技能内容来自 ZCode 官方插件 `pdf@0.2.11` 的 `pdf` 技能（作者 Z.ai，Apache-2.0，见 `.pi/skills/pdf/LICENSE.txt`）。

## 包含

- `.pi/skills/pdf/`：SKILL.md、briefs/configs/typesetting 参考、PDF/设计引擎 Python 与 Node 脚本。
- `.pi/scripts/zcode_libreoffice.py` 与 `libreoffice-profile/`：Office 转换/重算辅助脚本。

## 运行依赖

- Python 3.9+（ReportLab、pypdf、PyMuPDF、pikepdf、pdfplumber 等，按技能 setup 检查安装）。
- Poppler（`pdftoppm`/`pdftotext`/`pdfinfo`）、qpdf；可选 Playwright/Chromium（Creative/HTML→PDF）、Tectonic（LaTeX）、LibreOffice（Office→PDF）。
- 原技能中的 `zcode-python` 在 pi-web 环境不存在时会回退到 `python3`。

## 未打包

- ZCode 的 PDF 侧栏查看器与图片搜索 MCP 未打包；部分依赖在线图片搜索的路线需人工提供图片素材。
