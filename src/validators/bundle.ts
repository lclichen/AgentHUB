import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFrontmatter } from "../importer/frontmatter.ts";
import { normalizeBundleName } from "../importer/normalize.ts";
import { normalizeBundlePath, toPosixPath, walkFiles } from "../importer/paths.ts";
import type { BundleDeclarationDraft, CanonicalBundleDraft, ImportedFile } from "../importer/types.ts";

export type IssueSeverity = "error" | "warning" | "info";

export interface ValidationIssue {
  code: string;
  severity: IssueSeverity;
  message: string;
  path?: string;
  hint?: string;
}

export interface BundleValidationReport {
  schemaVersion: 1;
  ok: boolean;
  checkedAt: string;
  package?: { name: string; title: string; version: string };
  issues: ValidationIssue[];
  summary: { errors: number; warnings: number; infos: number; files: number; bytes: number };
}

export const MAX_BUNDLE_FILES = 20_000;
export const MAX_BUNDLE_BYTES = 200 * 1024 * 1024;
export const MAX_BUNDLE_CONFIG_FILES = 20;
export const MAX_BUNDLE_CONFIG_PATH_LENGTH = 200;

const ALLOWED_ROOT_FILES = new Set(["AGENTS.md", "readme.md", "manifest.json"]);
const DENIED_PI_PREFIXES = [".pi/bundles/", ".pi/attachments/", ".pi/artifacts/", ".pi/.bundle-lock.json"];
const CREDENTIAL_NAME_PATTERN =
  /(^|\/)(auth\.json|ssh\.json|sandbox-platform\.json|\.env(\..*)?|credentials?[^/]*|[^/]*\.(pem|key|p12|pfx))$/i;
const ALLOWED_ROOT_APKG_RUNTIME = new Set([".apkg_runtime/apkg.py", ".apkg_runtime/python.bundle"]);
const RESERVED_CONFIG_PATHS = new Set([
  ".pi/bundle.json",
  ".pi/mcp.json",
  ".pi/models.json",
  ".pi/settings.json",
  ".pi/subagents.json",
]);
const RESERVED_CONFIG_PREFIXES = [
  ".pi/skills/",
  ".pi/agents/",
  ".pi/prompts/",
  ".pi/themes/",
  ".pi/bundles/",
  ".pi/attachments/",
  ".pi/artifacts/",
  ".pi/.apkg_runtime/",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function byteLength(value: string | Uint8Array): number {
  return typeof value === "string" ? Buffer.byteLength(value, "utf8") : value.byteLength;
}

function parseJsonFile(value: string | Uint8Array, path: string, issues: ValidationIssue[]): unknown | undefined {
  const text = typeof value === "string" ? value : Buffer.from(value).toString("utf8");
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    issues.push({
      code: "json-invalid",
      severity: "error",
      path,
      message: `${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    });
    return undefined;
  }
}

function validateDeclaration(pkg: Record<string, unknown>, issues: ValidationIssue[]): void {
  const rawName = pkg.name;
  if (typeof rawName !== "string" || !rawName || normalizeBundleName(rawName).name !== rawName) {
    issues.push({
      code: "bundle-name-invalid",
      severity: "error",
      path: ".pi/bundle.json",
      message: `invalid bundle name: ${JSON.stringify(rawName)}`,
      hint: "name must match ^[\\w][\\w.-]{0,63}$ and must not contain '..'",
    });
  }
  if (typeof pkg.title !== "string" || !pkg.title.trim()) {
    issues.push({ code: "bundle-title-required", severity: "error", path: ".pi/bundle.json", message: "title is required" });
  }
  if (typeof pkg.version !== "string" || !pkg.version.trim()) {
    issues.push({ code: "bundle-version-required", severity: "error", path: ".pi/bundle.json", message: "version is required" });
  } else if (!/^v?\d+\.\d+\.\d+/.test(pkg.version.trim())) {
    issues.push({
      code: "bundle-version-not-semver",
      severity: "warning",
      path: ".pi/bundle.json",
      message: `version "${pkg.version}" is not SemVer; pi-web accepts it but SemVer is recommended`,
    });
  }
  if (pkg.installTarget !== undefined && pkg.installTarget !== "slot" && pkg.installTarget !== "root") {
    issues.push({
      code: "bundle-install-target-invalid",
      severity: "error",
      path: ".pi/bundle.json",
      message: "installTarget must be slot or root",
    });
  }
  if (pkg.channel !== undefined && typeof pkg.channel !== "string") {
    issues.push({ code: "bundle-channel-invalid", severity: "error", path: ".pi/bundle.json", message: "channel must be a string" });
  }
  if (pkg.dependencies !== undefined) {
    if (!Array.isArray(pkg.dependencies) || pkg.dependencies.some((item) => typeof item !== "string")) {
      issues.push({
        code: "bundle-dependencies-invalid",
        severity: "error",
        path: ".pi/bundle.json",
        message: "dependencies must be an array of strings",
      });
    }
  }
  if (pkg.tags !== undefined) {
    if (!Array.isArray(pkg.tags) || pkg.tags.length > 20) {
      issues.push({ code: "bundle-tags-invalid", severity: "error", path: ".pi/bundle.json", message: "tags must be an array of at most 20 strings" });
    } else {
      for (const tag of pkg.tags) {
        if (typeof tag !== "string" || !tag.trim() || tag.length > 40) {
          issues.push({ code: "bundle-tag-invalid", severity: "error", path: ".pi/bundle.json", message: "each tag must be a non-empty string <= 40 characters" });
          break;
        }
      }
    }
  }
  if (pkg.whenToUse !== undefined) {
    if (typeof pkg.whenToUse !== "string" || pkg.whenToUse.length > 300) {
      issues.push({ code: "bundle-when-to-use-invalid", severity: "error", path: ".pi/bundle.json", message: "whenToUse must be a string <= 300 characters" });
    }
  }
  if (pkg.prompts !== undefined) {
    if (!Array.isArray(pkg.prompts) || pkg.prompts.length > 10) {
      issues.push({ code: "bundle-prompts-invalid", severity: "error", path: ".pi/bundle.json", message: "prompts must be an array of at most 10 strings" });
    } else {
      for (const prompt of pkg.prompts) {
        if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 300) {
          issues.push({ code: "bundle-prompt-invalid", severity: "error", path: ".pi/bundle.json", message: "each prompt must be a non-empty string <= 300 characters" });
          break;
        }
      }
    }
  }
  if (pkg.configFiles !== undefined) {
    if (!Array.isArray(pkg.configFiles) || pkg.configFiles.length > MAX_BUNDLE_CONFIG_FILES) {
      issues.push({
        code: "bundle-config-files-invalid",
        severity: "error",
        path: ".pi/bundle.json",
        message: `configFiles must be an array of at most ${MAX_BUNDLE_CONFIG_FILES} entries`,
      });
    } else {
      const seen = new Set<string>();
      for (const entry of pkg.configFiles) {
        const record = typeof entry === "string" ? { path: entry } : isRecord(entry) ? entry : undefined;
        if (!record || typeof record.path !== "string") {
          issues.push({ code: "bundle-config-file-invalid", severity: "error", path: ".pi/bundle.json", message: "configFiles entries must have a string path" });
          continue;
        }
        const cleaned = record.path.trim().replace(/\\/g, "/").replace(/^\.\//, "");
        const lower = cleaned.toLowerCase();
        const valid =
          lower.startsWith(".pi/") &&
          cleaned.length <= MAX_BUNDLE_CONFIG_PATH_LENGTH &&
          !RESERVED_CONFIG_PATHS.has(lower) &&
          !RESERVED_CONFIG_PREFIXES.some((prefix) => lower.startsWith(prefix)) &&
          !CREDENTIAL_NAME_PATTERN.test(lower) &&
          !/^\.pi\/extensions\/[^/]+\/package\.json$/i.test(lower) &&
          cleaned.split("/").slice(1).every((segment) => segment && segment !== "." && segment !== "..");
        if (!valid || seen.has(lower)) {
          issues.push({
            code: "bundle-config-file-invalid",
            severity: "error",
            path: ".pi/bundle.json",
            message: `configFiles path is not allowed: ${JSON.stringify(record.path)}`,
          });
        } else {
          seen.add(lower);
        }
        if (record.description !== undefined && (typeof record.description !== "string" || record.description.length > 200)) {
          issues.push({ code: "bundle-config-file-description", severity: "error", path: ".pi/bundle.json", message: "configFiles description must be <= 200 characters" });
        }
      }
    }
  }
}

function validateMcp(parsed: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isRecord(parsed)) {
    issues.push({ code: "mcp-config-invalid", severity: "error", path, message: "MCP config root must be a JSON object" });
    return;
  }
  if (!isRecord(parsed.mcpServers)) {
    issues.push({ code: "mcp-config-invalid", severity: "error", path, message: "MCP config must contain an mcpServers object" });
    return;
  }
  for (const [name, raw] of Object.entries(parsed.mcpServers)) {
    const at = `${path}#mcpServers.${name}`;
    if (!/^[A-Za-z0-9_-]+$/.test(name)) {
      issues.push({ code: "mcp-server-name-invalid", severity: "error", path: at, message: `MCP server name "${name}" must use letters, digits, "_" or "-"` });
    }
    if (!isRecord(raw)) {
      issues.push({ code: "mcp-server-invalid", severity: "error", path: at, message: "MCP server definition must be an object" });
      continue;
    }
    const hasEndpoint =
      (typeof raw.command === "string" && raw.command.trim().length > 0) ||
      (typeof raw.url === "string" && raw.url.trim().length > 0) ||
      (typeof raw.socket === "string" && raw.socket.trim().length > 0);
    if (!hasEndpoint) {
      issues.push({ code: "mcp-server-invalid", severity: "error", path: at, message: "MCP server needs command (stdio), url, or socket" });
    }
    if (raw.args !== undefined && (!Array.isArray(raw.args) || raw.args.some((item) => typeof item !== "string"))) {
      issues.push({ code: "mcp-server-invalid", severity: "error", path: at, message: "args must be an array of strings" });
    }
    for (const key of ["env", "headers"] as const) {
      const value = raw[key];
      if (value !== undefined && (!isRecord(value) || Object.values(value).some((item) => typeof item !== "string"))) {
        issues.push({ code: "mcp-server-invalid", severity: "error", path: at, message: `${key} must be an object of strings` });
      }
    }
    if (raw.auth !== undefined && !["none", "bearer", "oauth"].includes(String(raw.auth))) {
      issues.push({ code: "mcp-server-invalid", severity: "error", path: at, message: "auth must be none, bearer, or oauth" });
    }
    if (raw.transport !== undefined && !["stdio", "http", "sse"].includes(String(raw.transport))) {
      issues.push({ code: "mcp-server-invalid", severity: "error", path: at, message: "transport must be stdio, http, or sse" });
    }
    for (const key of ["idleTimeout", "requestTimeoutMs", "toolTimeoutMs"] as const) {
      if (raw[key] !== undefined && typeof raw[key] !== "number") {
        issues.push({ code: "mcp-server-invalid", severity: "error", path: at, message: `${key} must be a number` });
      }
    }
    if (JSON.stringify(raw).includes("CLAUDE_")) {
      issues.push({
        code: "mcp-claude-placeholder",
        severity: "warning",
        path: at,
        message: "MCP server references CLAUDE_* variables that pi-web does not resolve; replace with explicit paths or environment variables",
        hint: "pi-web resolves ${NAME} from the server environment, not Claude plugin-root variables",
      });
    }
  }
}

function validateModels(parsed: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isRecord(parsed)) {
    issues.push({ code: "models-config-invalid", severity: "error", path, message: "models.json root must be an object" });
    return;
  }
  if (!isRecord(parsed.providers)) {
    issues.push({
      code: "models-config-invalid",
      severity: "error",
      path,
      message: "models.json must contain providers: { <id>: { models: [...] } }",
      hint: "legacy modelList shape is not supported by pi",
    });
    return;
  }
  for (const [id, provider] of Object.entries(parsed.providers)) {
    const at = `${path}#providers.${id}`;
    if (!isRecord(provider) || !Array.isArray(provider.models)) {
      issues.push({ code: "models-config-invalid", severity: "error", path: at, message: "provider must be an object with a models array" });
      continue;
    }
    provider.models.forEach((model, index) => {
      if (!isRecord(model) || typeof model.id !== "string" || !model.id.trim()) {
        issues.push({ code: "models-config-invalid", severity: "error", path: `${at}.models[${index}]`, message: "model must be an object with a non-empty id" });
      }
    });
    for (const key of ["api", "baseUrl", "apiKey"] as const) {
      if (provider[key] !== undefined && typeof provider[key] !== "string") {
        issues.push({ code: "models-config-invalid", severity: "error", path: at, message: `${key} must be a string` });
      }
    }
  }
}

const SKILL_CLAUDE_FIELDS = ["when_to_use", "argument-hint", "context", "agent", "hooks", "paths", "shell"] as const;

function validateSkill(frontmatter: Record<string, unknown> | null, path: string, issues: ValidationIssue[]): void {
  if (!frontmatter) {
    issues.push({ code: "skill-frontmatter-missing", severity: "warning", path, message: "SKILL.md has no YAML frontmatter" });
    return;
  }
  if (typeof frontmatter.name !== "string" || !frontmatter.name.trim()) {
    issues.push({ code: "skill-name-missing", severity: "error", path, message: "SKILL.md frontmatter is missing name" });
  }
  if (typeof frontmatter.description !== "string" || !frontmatter.description.trim()) {
    issues.push({ code: "skill-description-missing", severity: "error", path, message: "SKILL.md frontmatter is missing description" });
  }
  const claudeFields = SKILL_CLAUDE_FIELDS.filter((field) => field in frontmatter);
  if (claudeFields.length > 0) {
    issues.push({
      code: "skill-claude-fields",
      severity: "warning",
      path,
      message: `SKILL.md uses Claude-specific frontmatter fields not guaranteed in pi-web: ${claudeFields.join(", ")}`,
    });
  }
}

function validateAgent(content: string, path: string, issues: ValidationIssue[]): void {
  const parsed = parseFrontmatter(content);
  if (parsed.error) {
    issues.push({ code: "agent-frontmatter-invalid", severity: "warning", path, message: `agent frontmatter: ${parsed.error}` });
    return;
  }
  if (!parsed.frontmatter && content.trim()) {
    issues.push({ code: "agent-frontmatter-missing", severity: "warning", path, message: "agent profile has no YAML frontmatter" });
  }
}

export interface LoadedBundle {
  draft?: CanonicalBundleDraft;
  issues: ValidationIssue[];
}

/** Load a materialized bundle directory into a draft, including path-policy issues. */
export function loadBundleFromDirectory(bundleDir: string): LoadedBundle {
  const issues: ValidationIssue[] = [];
  const declarationPath = join(bundleDir, ".pi", "bundle.json");
  if (!existsSync(declarationPath)) {
    issues.push({ code: "bundle-declaration-missing", severity: "error", path: ".pi/bundle.json", message: "missing .pi/bundle.json" });
    return { issues };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(declarationPath, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    issues.push({
      code: "bundle-declaration-invalid",
      severity: "error",
      path: ".pi/bundle.json",
      message: `.pi/bundle.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    });
    return { issues };
  }
  if (!isRecord(raw)) {
    issues.push({ code: "bundle-declaration-invalid", severity: "error", path: ".pi/bundle.json", message: ".pi/bundle.json must contain a JSON object" });
    return { issues };
  }
  const { files: walked, skipped } = walkFiles(bundleDir);
  for (const skippedEntry of skipped) {
    issues.push({
      code: "bundle-entry-skipped",
      severity: "warning",
      path: skippedEntry.path,
      message: `skipped ${skippedEntry.reason} entry in bundle: ${skippedEntry.path}`,
    });
  }
  const files: ImportedFile[] = [];
  for (const file of walked) {
    if (file === ".pi/bundle.json") continue;
    const absolute = join(bundleDir, ...file.split("/"));
    try {
      if (lstatSync(absolute).isFile()) {
        files.push({ path: file, content: readFileSync(absolute) });
      }
    } catch (error) {
      issues.push({
        code: "bundle-file-unreadable",
        severity: "error",
        path: file,
        message: `cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }
  return {
    issues,
    draft: {
      format: "internal-bundle",
      package: raw as unknown as BundleDeclarationDraft,
      files,
    },
  };
}


/**
 * Deterministic validation of a canonical draft. This is the authority for
 * "can this bundle be installed/published in pi-web"; Agent-assisted repair
 * may only propose edits that must pass this validator again.
 */
export function validateBundleDraft(draft: CanonicalBundleDraft): BundleValidationReport {
  const issues: ValidationIssue[] = [];
  const pkg = draft.package as unknown;
  if (!isRecord(pkg)) {
    issues.push({ code: "bundle-declaration-invalid", severity: "error", path: ".pi/bundle.json", message: ".pi/bundle.json must contain a JSON object" });
  } else {
    validateDeclaration(pkg, issues);
  }

  let files = 0;
  let bytes = 0;
  const seen = new Set<string>();
  for (const file of draft.files) {
    files += 1;
    bytes += byteLength(file.content);
    let safe: string;
    try {
      safe = normalizeBundlePath(file.path);
    } catch (error) {
      issues.push({ code: "bundle-path-invalid", severity: "error", path: String(file.path), message: error instanceof Error ? error.message : String(error) });
      continue;
    }
    if (seen.has(safe)) {
      issues.push({ code: "bundle-path-duplicate", severity: "error", path: safe, message: `duplicate bundle path: ${safe}` });
    }
    seen.add(safe);
    if (safe === ".pi/bundle.json") continue;
    const lower = safe.toLowerCase();
    if (CREDENTIAL_NAME_PATTERN.test(lower)) {
      issues.push({ code: "bundle-credential-file", severity: "error", path: safe, message: `credential/blocked file must not be in a bundle: ${safe}` });
      continue;
    }
    if (lower.startsWith(".pi/")) {
      if (DENIED_PI_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
        issues.push({ code: "bundle-path-denied", severity: "error", path: safe, message: `denied bundle path: ${safe}` });
      }
      continue;
    }
    if (ALLOWED_ROOT_FILES.has(safe)) continue;
    if (ALLOWED_ROOT_APKG_RUNTIME.has(safe)) continue;
    if (safe.startsWith("labs/")) {
      issues.push({ code: "bundle-legacy-labs-path", severity: "info", path: safe, message: `legacy labs/ path: ${safe}` });
      continue;
    }
    issues.push({ code: "bundle-path-outside-layout", severity: "error", path: safe, message: `path is outside the allowed bundle layout: ${safe}` });
  }
  if (files > MAX_BUNDLE_FILES) {
    issues.push({ code: "bundle-too-many-files", severity: "error", message: `bundle has ${files} files, limit is ${MAX_BUNDLE_FILES}` });
  }
  if (bytes > MAX_BUNDLE_BYTES) {
    issues.push({ code: "bundle-too-large", severity: "error", message: `bundle size ${bytes} exceeds ${MAX_BUNDLE_BYTES} bytes` });
  }

  const byPath = new Map(draft.files.map((file) => [file.path, file]));
  const mcpFile = byPath.get(".pi/mcp.json");
  if (mcpFile && !CREDENTIAL_NAME_PATTERN.test(".pi/mcp.json")) {
    const parsed = parseJsonFile(mcpFile.content, ".pi/mcp.json", issues);
    if (parsed !== undefined) validateMcp(parsed, ".pi/mcp.json", issues);
  }
  const modelsFile = byPath.get(".pi/models.json");
  if (modelsFile) {
    const parsed = parseJsonFile(modelsFile.content, ".pi/models.json", issues);
    if (parsed !== undefined) validateModels(parsed, ".pi/models.json", issues);
  }

  for (const file of draft.files) {
    const path = toPosixPath(file.path);
    const lower = path.toLowerCase();
    if (/^\.pi\/skills\/[^/]+\/skill\.md$/.test(lower) || lower === ".pi/skills/skill.md") {
      const text = typeof file.content === "string" ? file.content : Buffer.from(file.content).toString("utf8");
      const parsed = parseFrontmatter(text);
      if (parsed.error) {
        issues.push({ code: "skill-frontmatter-invalid", severity: "error", path, message: parsed.error });
      } else {
        validateSkill(parsed.frontmatter, path, issues);
      }
      continue;
    }
    if (/^\.pi\/agents\/[^/]+\.md$/i.test(path)) {
      const text = typeof file.content === "string" ? file.content : Buffer.from(file.content).toString("utf8");
      validateAgent(text, path, issues);
      continue;
    }
    if (/^\.pi\/prompts\/.+\.md$/i.test(path)) {
      const text = typeof file.content === "string" ? file.content : Buffer.from(file.content).toString("utf8");
      const parsed = parseFrontmatter(text);
      if (parsed.error) {
        issues.push({ code: "prompt-frontmatter-invalid", severity: "warning", path, message: `prompt frontmatter: ${parsed.error}` });
      }
      continue;
    }
    if (/^\.pi\/extensions\/[^/]+\/package\.json$/i.test(path)) {
      const parsed = parseJsonFile(file.content, path, issues);
      if (parsed !== undefined && !isRecord(parsed)) {
        issues.push({ code: "extension-package-json-invalid", severity: "error", path, message: "extension package.json must be a JSON object" });
      }
    }
  }

  const counts = { errors: 0, warnings: 0, infos: 0 };
  for (const issue of issues) {
    if (issue.severity === "error") counts.errors += 1;
    else if (issue.severity === "warning") counts.warnings += 1;
    else counts.infos += 1;
  }
  const declared = isRecord(pkg) ? (pkg as Partial<BundleDeclarationDraft>) : undefined;
  return {
    schemaVersion: 1,
    ok: counts.errors === 0,
    checkedAt: new Date().toISOString(),
    ...(declared && typeof declared.name === "string" && typeof declared.title === "string" && typeof declared.version === "string"
      ? { package: { name: declared.name, title: declared.title, version: declared.version } }
      : {}),
    issues,
    summary: { ...counts, files, bytes },
  };
}

export function validateBundleDirectoryFull(bundleDir: string): BundleValidationReport {
  const loaded = loadBundleFromDirectory(bundleDir);
  if (!loaded.draft) {
    const report = validateBundleDraft({ format: "internal-bundle", package: {} as BundleDeclarationDraft, files: [] });
    const issues = [...loaded.issues, ...report.issues.filter((issue) => issue.code !== "bundle-name-invalid" && issue.code !== "bundle-title-required" && issue.code !== "bundle-version-required")];
    return {
      ...report,
      issues,
      ok: false,
      summary: {
        errors: issues.filter((issue) => issue.severity === "error").length,
        warnings: issues.filter((issue) => issue.severity === "warning").length,
        infos: issues.filter((issue) => issue.severity === "info").length,
        files: 0,
        bytes: 0,
      },
    };
  }
  const report = validateBundleDraft(loaded.draft);
  if (loaded.issues.length > 0) {
    const issues = [...loaded.issues, ...report.issues];
    const errors = issues.filter((issue) => issue.severity === "error").length;
    const warnings = issues.filter((issue) => issue.severity === "warning").length;
    const infos = issues.filter((issue) => issue.severity === "info").length;
    return { ...report, issues, ok: errors === 0, summary: { ...report.summary, errors, warnings, infos } };
  }
  return report;
}
