import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { normalizeBundleName } from "./importer/normalize.ts";
import { walkFiles } from "./importer/paths.ts";
import type { BundleDeclarationDraft } from "./importer/types.ts";

export interface BundleValidationResult {
  ok: boolean;
  bundleDir: string;
  packageName?: string;
  version?: string;
  problems: string[];
}

const ALLOWED_ROOT_FILES = new Set(["AGENTS.md", "readme.md", "manifest.json"]);
const DENIED_PREFIXES = [".pi/bundles/", ".pi/attachments/", ".pi/artifacts/", ".pi/.bundle-lock.json"];
const DENIED_ROOT_NAMES = new Set([
  "auth.json",
  "ssh.json",
  "sandbox-platform.json",
  ".bundle-lock.json",
  ".env",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Lightweight local validation for a materialized bundle directory. It mirrors
 * the pi-web bundle path rules that matter to the importer; deeper checks
 * (MCP/models schema, apkg licenses, project trust) stay in pi-web.
 */
export function validateBundleDirectory(bundleDir: string): BundleValidationResult {
  const problems: string[] = [];
  const result: BundleValidationResult = { ok: false, bundleDir, problems };
  const declarationPath = join(bundleDir, ".pi", "bundle.json");
  if (!existsSync(declarationPath)) {
    problems.push("missing .pi/bundle.json");
    return result;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(declarationPath, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    problems.push(`.pi/bundle.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
    return result;
  }
  if (!isRecord(parsed)) {
    problems.push(".pi/bundle.json must contain a JSON object");
    return result;
  }
  const pkg = parsed as Partial<BundleDeclarationDraft>;
  if (typeof pkg.name !== "string" || !pkg.name || normalizeBundleName(pkg.name).name !== pkg.name) {
    problems.push(`invalid bundle name: ${JSON.stringify(pkg.name)}`);
  } else {
    result.packageName = pkg.name;
  }
  if (typeof pkg.title !== "string" || !pkg.title.trim()) problems.push("title is required");
  if (typeof pkg.version !== "string" || !pkg.version.trim()) problems.push("version is required");
  else result.version = pkg.version;
  if (pkg.installTarget !== undefined && pkg.installTarget !== "slot" && pkg.installTarget !== "root") {
    problems.push("installTarget must be slot or root");
  }
  if (pkg.tags !== undefined) {
    if (!Array.isArray(pkg.tags) || pkg.tags.length > 20) problems.push("tags must be an array of at most 20 strings");
    else if (pkg.tags.some((tag) => typeof tag !== "string" || tag.length > 40)) problems.push("each tag must be <= 40 characters");
  }
  if (pkg.prompts !== undefined) {
    if (!Array.isArray(pkg.prompts) || pkg.prompts.length > 10) problems.push("prompts must be an array of at most 10 strings");
    else if (pkg.prompts.some((prompt) => typeof prompt !== "string" || prompt.length > 300)) {
      problems.push("each prompt must be <= 300 characters");
    }
  }

  const { files } = walkFiles(bundleDir);
  for (const file of files) {
    const lower = file.toLowerCase();
    if (file === ".pi/bundle.json") continue;
    if (lower.startsWith(".pi/")) {
      if (DENIED_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
        problems.push(`denied bundle path: ${file}`);
      }
      continue;
    }
    if (ALLOWED_ROOT_FILES.has(file)) continue;
    if (DENIED_ROOT_NAMES.has(lower)) {
      problems.push(`credential/blocked file must not be in a bundle: ${file}`);
      continue;
    }
    problems.push(`path is outside the allowed bundle layout: ${file}`);
  }
  try {
    if (!statSync(bundleDir).isDirectory()) problems.push("bundle path is not a directory");
  } catch {
    problems.push("bundle path does not exist");
  }

  result.ok = problems.length === 0;
  return result;
}
