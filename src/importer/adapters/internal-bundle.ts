import { readFileSync } from "node:fs";
import { join } from "node:path";
import { addFile, jsonText } from "./common.ts";
import { parseJsonText } from "../normalize.ts";
import { readText, walkFiles } from "../paths.ts";
import { Reporter } from "../report.ts";
import { ImportError, type CanonicalBundleDraft, type ImportResult, type BundleDeclarationDraft } from "../types.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Re-import an already canonical pi-web bundle (`.pi/bundle.json` at root).
 * Preserves the declaration verbatim (including pi-web's `format` stamp if
 * present; the service strips it on apply when needed) and copies all files so
 * deterministic validation can accept or reject the package.
 */
export function importInternalBundle(root: string): ImportResult {
  const reporter = new Reporter({ format: "internal-bundle", sourcePath: root });
  const { files, skipped } = walkFiles(root);
  for (const item of skipped) {
    reporter.warn("source-entry-skipped", `Skipped ${item.reason} entry: ${item.path}`, item.path);
  }
  if (!files.includes(".pi/bundle.json")) throw new ImportError("No .pi/bundle.json found in the source directory");
  const parsed = parseJsonText(readText(root, ".pi/bundle.json"), ".pi/bundle.json");
  if (!isRecord(parsed)) throw new ImportError(".pi/bundle.json must contain a JSON object");
  if (typeof parsed.name !== "string" || !parsed.name.trim()) throw new ImportError(".pi/bundle.json is missing required field \"name\"");
  if (typeof parsed.title !== "string" || !parsed.title.trim()) throw new ImportError(".pi/bundle.json is missing required field \"title\"");
  if (typeof parsed.version !== "string" || !parsed.version.trim()) throw new ImportError(".pi/bundle.json is missing required field \"version\"");

  const draft: CanonicalBundleDraft = {
    format: "internal-bundle",
    package: { ...(parsed as unknown as BundleDeclarationDraft) },
    files: [],
  };
  reporter.setPackage(draft.package);
  for (const file of files) {
    if (file === ".pi/bundle.json") continue;
    addFile(draft, file, readFileSync(join(root, ...file.split("/"))));
    reporter.mapped(file, file, "file");
  }
  void jsonText;
  return { draft, report: reporter.finalize() };
}
