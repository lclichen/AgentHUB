import { basename } from "node:path";
import { addFile } from "./common.ts";
import { normalizeBundleName, normalizeVersion, truncateText } from "../normalize.ts";
import { readText, walkFiles } from "../paths.ts";
import { Reporter } from "../report.ts";
import { ImportError, type CanonicalBundleDraft, type ImportResult } from "../types.ts";

function firstDescription(text: string): string | undefined {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.replace(/^#+\s*/, "").trim();
    if (trimmed) return truncateText(trimmed, 300);
  }
  return undefined;
}

/** Import an `AGENTS.md` directory as a minimal instructions-only bundle. */
export function importAgentsMd(root: string, rootLabel = basename(root)): ImportResult {
  const reporter = new Reporter({ format: "agents-md", sourcePath: root });
  const { files, skipped } = walkFiles(root);
  for (const item of skipped) {
    reporter.warn("source-entry-skipped", `Skipped ${item.reason} entry: ${item.path}`, item.path);
  }

  const upper = files.includes("AGENTS.md");
  const lower = files.includes("agents.md");
  if (!upper && !lower) throw new ImportError("No AGENTS.md found in the source directory");
  const chosen = upper ? "AGENTS.md" : "agents.md";
  if (upper && lower) {
    reporter.warn("agents-md-duplicate", "Both AGENTS.md and agents.md exist; AGENTS.md wins", "agents.md");
  }
  const content = readText(root, chosen);
  const normalizedName = normalizeBundleName(rootLabel, "instructions");
  const version = normalizeVersion(undefined);
  if (version.warning) reporter.warn("version-missing", version.warning);

  const draft: CanonicalBundleDraft = {
    format: "agents-md",
    package: {
      name: normalizedName.name,
      title: rootLabel || normalizedName.name,
      ...(firstDescription(content) ? { description: firstDescription(content) } : {}),
      version: version.version,
      channel: "stable",
      installTarget: "slot",
      source: { format: "agents-md", originalName: rootLabel },
    },
    files: [],
  };
  reporter.setPackage(draft.package);
  addFile(draft, "AGENTS.md", content);
  reporter.mapped(chosen, "AGENTS.md", "instructions");
  if (chosen !== "AGENTS.md") reporter.adapted(chosen, "renamed to AGENTS.md");

  for (const file of files) {
    if (file === chosen || file === "agents.md") continue;
    if (file.endsWith("/AGENTS.md") || file.endsWith("/agents.md") || file === "AGENTS.md") {
      reporter.unsupported(file, "nested AGENTS.md is not part of a single pi-web bundle");
    } else {
      reporter.unsupported(file, "unmapped file in AGENTS.md import");
    }
  }

  return { draft, report: reporter.finalize() };
}
