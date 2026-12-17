import { validateBundleDirectoryFull, type BundleValidationReport, type ValidationIssue } from "./validators/bundle.ts";

export interface BundleValidationResult {
  ok: boolean;
  bundleDir: string;
  packageName?: string;
  version?: string;
  /** Human-readable issue messages (kept for the Phase 0 CLI/tests API). */
  problems: string[];
  issues?: ValidationIssue[];
  summary?: BundleValidationReport["summary"];
}

/**
 * Validate a materialized bundle directory. Uses the deterministic validator
 * in `validators/bundle.ts`; the legacy `problems` string list is preserved
 * for the CLI and existing callers.
 */
export function validateBundleDirectory(bundleDir: string): BundleValidationResult {
  const report = validateBundleDirectoryFull(bundleDir);
  return {
    ok: report.ok,
    bundleDir,
    ...(report.package ? { packageName: report.package.name, version: report.package.version } : {}),
    problems: report.issues.map((issue) => issue.message),
    issues: report.issues,
    summary: report.summary,
  };
}
