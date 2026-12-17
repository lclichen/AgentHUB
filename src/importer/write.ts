import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { normalizeBundlePath } from "./paths.ts";
import { normalizeBundleName } from "./normalize.ts";
import type { CanonicalBundleDraft, ImportedFile } from "./types.ts";

export interface WriteBundleOptions {
  /** Allow writing into a non-empty directory (overwrite matching files). */
  force?: boolean;
}

export interface WriteBundleResult {
  outDir: string;
  bundleJson: string;
  filesWritten: string[];
}

function validatePackage(draft: CanonicalBundleDraft): void {
  const pkg = draft.package;
  if (!pkg.name || normalizeBundleName(pkg.name).name !== pkg.name) {
    throw new Error(`Invalid bundle package name: ${JSON.stringify(pkg.name)}`);
  }
  if (!pkg.title?.trim()) throw new Error("Bundle title must not be empty");
  // pi-web tolerates non-SemVer version strings (semver ones sort first; e.g.
  // "rolling" sorts after). Import adapters already warn about non-SemVer.
  if (!pkg.version?.trim()) throw new Error("Bundle version must not be empty");
}

function assertUniquePaths(files: readonly ImportedFile[]): void {
  const seen = new Set<string>();
  for (const file of files) {
    const safe = normalizeBundlePath(file.path);
    if (safe === ".pi/bundle.json") throw new Error("files must not contain .pi/bundle.json (it is generated from package)");
    if (seen.has(safe)) throw new Error(`duplicate bundle path: ${safe}`);
    seen.add(safe);
  }
}

/**
 * Materialize a draft into an output directory. The declaration is written
 * as `.pi/bundle.json` and every imported file is validated for path safety
 * before anything touches disk. This is a local CLI helper, not the atomic
 * staging install used by the future AgentHUB service.
 */
export function writeBundleDraft(
  draft: CanonicalBundleDraft,
  outDir: string,
  options: WriteBundleOptions = {},
): WriteBundleResult {
  validatePackage(draft);
  assertUniquePaths(draft.files);

  if (existsSync(outDir) && !options.force) {
    const entries = readdirSync(outDir);
    if (entries.length > 0) {
      throw new Error(`Output directory is not empty: ${outDir} (pass --force to overwrite)`);
    }
  }

  const bundleJson = join(outDir, ".pi", "bundle.json");
  mkdirSync(dirname(bundleJson), { recursive: true });
  const declaration = { ...draft.package };
  writeFileSync(bundleJson, `${JSON.stringify(declaration, null, 2)}\n`, "utf8");
  const written = [".pi/bundle.json"];

  for (const file of draft.files) {
    const safe = normalizeBundlePath(file.path);
    const target = join(outDir, ...safe.split("/"));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.content);
    written.push(safe);
  }
  return { outDir, bundleJson, filesWritten: written.sort() };
}
