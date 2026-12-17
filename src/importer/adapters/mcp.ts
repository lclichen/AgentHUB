import { basename } from "node:path";
import { addFile, jsonText } from "./common.ts";
import { normalizeMcpServersMap } from "../mcp-normalize.ts";
import { normalizeBundleName, normalizeVersion, parseJsonText, truncateText } from "../normalize.ts";
import { readText, walkFiles } from "../paths.ts";
import { Reporter } from "../report.ts";
import { ImportError, type CanonicalBundleDraft, type ImportResult } from "../types.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Import a standalone Claude/pi `.mcp.json` file as a bundle. */
export function importMcpConfig(root: string, rootLabel = basename(root)): ImportResult {
  const reporter = new Reporter({ format: "mcp-config", sourcePath: root });
  const { files, skipped } = walkFiles(root);
  for (const item of skipped) {
    reporter.warn("source-entry-skipped", `Skipped ${item.reason} entry: ${item.path}`, item.path);
  }
  if (!files.includes(".mcp.json")) throw new ImportError("No .mcp.json found in the source directory");

  const parsed = parseJsonText(readText(root, ".mcp.json"), ".mcp.json");
  if (!isRecord(parsed)) throw new ImportError(".mcp.json must contain a JSON object");
  if (!isRecord(parsed.mcpServers)) {
    throw new ImportError(".mcp.json must contain an mcpServers object");
  }
  const servers = normalizeMcpServersMap(parsed.mcpServers, reporter, { sourceLabel: ".mcp.json" });

  const normalizedName = normalizeBundleName(rootLabel, "mcp");
  const version = normalizeVersion(undefined);
  if (version.warning) reporter.warn("version-missing", version.warning);

  const draft: CanonicalBundleDraft = {
    format: "mcp-config",
    package: {
      name: normalizedName.name,
      title: rootLabel || normalizedName.name,
      description: truncateText(`MCP servers imported from .mcp.json (${Object.keys(servers).join(", ") || "none"})`, 500),
      version: version.version,
      channel: "stable",
      installTarget: "slot",
      source: { format: "mcp-config", originalName: rootLabel },
    },
    files: [],
  };
  reporter.setPackage(draft.package);
  addFile(draft, ".pi/mcp.json", jsonText({ mcpServers: servers }));
  reporter.mapped(".mcp.json", ".pi/mcp.json", "mcp");

  for (const file of files) {
    if (file === ".mcp.json") continue;
    reporter.unsupported(file, "unmapped file in MCP config import");
  }

  return { draft, report: reporter.finalize() };
}
