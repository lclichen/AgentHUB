import { dump as dumpYaml, load as parseYaml } from "js-yaml";

export interface FrontmatterResult {
  frontmatter: Record<string, unknown> | null;
  body: string;
  error?: string;
}

/**
 * Parse a leading YAML frontmatter block the way pi/SKILL.md files use it.
 * Invalid YAML is reported, never thrown: the adapter decides whether the
 * diagnostic is fatal or only a review warning.
 */
export function parseFrontmatter(text: string): FrontmatterResult {
  const normalized = text.replace(/^\uFEFF/, "");
  if (!normalized.startsWith("---")) return { frontmatter: null, body: normalized };
  const lines = normalized.split(/\r?\n/);
  if (lines[0].trim() !== "---") return { frontmatter: null, body: normalized };
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (end < 0) return { frontmatter: null, body: normalized, error: "frontmatter has no closing ---" };
  const yamlText = lines.slice(1, end).join("\n");
  const body = lines.slice(end + 1).join("\n");
  try {
    const parsed = parseYaml(yamlText);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { frontmatter: null, body, error: "frontmatter must be a YAML mapping" };
    }
    return { frontmatter: parsed as Record<string, unknown>, body };
  } catch (error) {
    return { frontmatter: null, body, error: `invalid YAML: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** Replace a SKILL.md frontmatter block, preserving its body; malformed input is left untouched. */
export function replaceFrontmatter(text: string, frontmatter: Record<string, unknown>): string {
  const result = parseFrontmatter(text);
  if (!result.frontmatter || result.error) return text;
  const yaml = dumpYaml(frontmatter, { noRefs: true, lineWidth: 1000 }).trimEnd();
  return `---\n${yaml}\n---\n${result.body}`;
}
