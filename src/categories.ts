export interface AgentCategory {
  id: string;
  name: string;
  icon: string;
  description: string;
}

export const AGENT_CATEGORIES: AgentCategory[] = [
  { id: "office", name: "办公效率", icon: "📊", description: "PPT、Excel、Word、PDF 与日常办公文档" },
  { id: "dev", name: "开发与配置", icon: "🛠️", description: "代码协作、Agent/技能/配置包开发与校验" },
  { id: "testing", name: "测试与质检", icon: "🧪", description: "Web UI 测试、质量检查与验收" },
  { id: "content", name: "内容创作", icon: "🎨", description: "设计、写作、图文与创意内容" },
  { id: "productivity", name: "效率通用", icon: "✨", description: "通用助手与跨场景效率工具" },
];

const CATEGORY_IDS = new Set(AGENT_CATEGORIES.map((category) => category.id));

export function isKnownCategory(value: unknown): value is string {
  return typeof value === "string" && CATEGORY_IDS.has(value);
}

export function categoryById(id: string | null | undefined): AgentCategory {
  return AGENT_CATEGORIES.find((category) => category.id === id) ?? AGENT_CATEGORIES[AGENT_CATEGORIES.length - 1];
}

export function defaultIconForCategory(category: string): string {
  return categoryById(category).icon;
}

export function inferCategory(input: {
  name?: string | null;
  title?: string | null;
  description?: string | null;
  tags?: string[] | null;
  skills?: string[] | null;
}): string {
  const text = [input.name, input.title, input.description, ...(input.tags ?? []), ...(input.skills ?? [])]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  const has = (...words: string[]): boolean => words.some((word) => text.includes(word.toLowerCase()));
  if (has("ppt", "pptx", "幻灯片", "演示文稿", "presentation", "slide", "excel", "xlsx", "spreadsheet", "表格", "csv", "word", "docx", "文档", "report", "合同", "简历", "公文", "pdf", "排版")) {
    return "office";
  }
  if (has("测试", "质检", "验收", "qa", "testing", "test", "web-ui", "web ui", "前端测试", "浏览器")) {
    return "testing";
  }
  if (has("设计", "design", "创作", "写作", "文案", "图片", "视频", "海报", "creative")) {
    return "content";
  }
  if (has("git", "code", "代码", "lint", "validate", "bundle", "配置包", "mcp", "plugin", "skill", "技能", "校验", "修复", "agent", "开发")) {
    return "dev";
  }
  return "productivity";
}
