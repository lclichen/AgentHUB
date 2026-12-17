/**
 * Normalization helpers aligned with pi-web's bundle v3 rules in
 * `lib/project-config-bundle.ts` and `lib/bundle-package-id.ts`.
 */

const PACKAGE_NAME_PATTERN = /^[\w][\w.-]{0,63}$/;
export const MAX_BUNDLE_TAGS = 20;
export const MAX_BUNDLE_TAG_LENGTH = 40;
export const MAX_BUNDLE_PROMPTS = 10;
export const MAX_BUNDLE_PROMPT_LENGTH = 300;
export const MAX_BUNDLE_WHEN_TO_USE_LENGTH = 300;

export interface NormalizedName {
  name: string;
  changed: boolean;
}

/**
 * Turn an external package/plugin/skill name into pi-web's package-name
 * grammar (letters/digits/_/./-, 64 chars, starts with a word character).
 */
export function normalizeBundleName(raw: unknown, fallback = "pkg"): NormalizedName {
  if (typeof raw !== "string") return { name: fallback, changed: true };
  const original = raw.trim();
  let name = original
    .replace(/[^\w.-]+/g, "-")
    .replace(/^[.-]+/, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 64);
  if (!name) name = fallback;
  if (!PACKAGE_NAME_PATTERN.test(name)) {
    name = name.replace(/[^\w.-]/g, "").slice(0, 64);
    if (!/^[\w]/.test(name)) name = `pkg-${name || fallback}`.slice(0, 64);
    if (!PACKAGE_NAME_PATTERN.test(name)) name = fallback;
  }
  return { name, changed: name !== original };
}

export function normalizeTags(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const value = entry.trim().slice(0, MAX_BUNDLE_TAG_LENGTH);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
    if (out.length >= MAX_BUNDLE_TAGS) break;
  }
  return out.length > 0 ? out : undefined;
}

export function normalizePrompts(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const value = entry.replace(/\s+/g, " ").trim().slice(0, MAX_BUNDLE_PROMPT_LENGTH);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
    if (out.length >= MAX_BUNDLE_PROMPTS) break;
  }
  return out.length > 0 ? out : undefined;
}

export function normalizeWhenToUse(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim().slice(0, MAX_BUNDLE_WHEN_TO_USE_LENGTH);
  return value || undefined;
}

const SEMVER_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function isValidSemver(value: string): boolean {
  return SEMVER_PATTERN.test(value.trim());
}

export interface VersionResult {
  version: string;
  warning?: string;
}

/**
 * Preserve a declared version; strip a leading `v`; fill `0.0.0` (matching
 * pi-web's treatment of undeclared versions) and flag non-semver values.
 */
export function normalizeVersion(raw: unknown, fallback = "0.0.0"): VersionResult {
  if (typeof raw !== "string" || !raw.trim()) {
    return { version: fallback, warning: "未声明 version，已按 pi-web 约定填为 0.0.0" };
  }
  const trimmed = raw.trim();
  const version = trimmed.startsWith("v") ? trimmed.slice(1) : trimmed;
  if (!isValidSemver(version)) {
    return { version, warning: `version "${raw}" 不是 SemVer；已保留原值，请人工确认` };
  }
  return { version };
}

export function asStringArray(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = raw.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim());
  return out.length > 0 ? out : undefined;
}

export function truncateText(value: unknown, max = 500): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.replace(/\s+/g, " ").trim();
  if (!trimmed) return undefined;
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

/** Parse JSON with a UTF-8 BOM tolerated, throwing a readable error. */
export function parseJsonText(text: string, label: string): unknown {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new Error(`${label} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}
