import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { importAgentSkills } from "./adapters/agent-skills.ts";
import { importAgentsMd } from "./adapters/agents-md.ts";
import { importApm } from "./adapters/apm.ts";
import { importClaudePlugin } from "./adapters/claude-plugin.ts";
import { importInternalBundle } from "./adapters/internal-bundle.ts";
import { importMcpConfig } from "./adapters/mcp.ts";
import { importMcpRegistry } from "./adapters/mcp-registry.ts";
import { detectFormat } from "./detect.ts";
import { walkFiles } from "./paths.ts";
import { ImportError, type ImportFormat, type ImportResult } from "./types.ts";

export interface ImportDirectoryOptions {
  /** Override marker detection (until marketplace/APM adapters exist). */
  format?: ImportFormat;
}

export function treeDigest(root: string): string {
  const { files } = walkFiles(root);
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(file);
    hash.update("\0");
    hash.update(readFileSync(join(root, file)));
    hash.update("\0");
  }
  return `sha256:${hash.digest("hex")}`;
}

/**
 * Import a directory from a supported external format into a canonical draft.
 * Nothing is written by this call.
 */
export function importDirectory(sourceRoot: string, options: ImportDirectoryOptions = {}): ImportResult {
  let stats;
  try {
    stats = statSync(sourceRoot);
  } catch {
    throw new ImportError(`Source directory does not exist: ${sourceRoot}`);
  }
  if (!stats.isDirectory()) {
    throw new ImportError(`Source must be a directory in the current phase: ${sourceRoot}`);
  }

  const format = options.format ?? detectFormat(sourceRoot);
  let result: ImportResult;
  switch (format) {
    case "claude-plugin":
      result = importClaudePlugin(sourceRoot);
      break;
    case "agent-skill":
      result = importAgentSkills(sourceRoot);
      break;
    case "agents-md":
      result = importAgentsMd(sourceRoot);
      break;
    case "mcp-config":
      result = importMcpConfig(sourceRoot);
      break;
    case "mcp-registry":
      result = importMcpRegistry(sourceRoot);
      break;
    case "apm":
      result = importApm(sourceRoot);
      break;
    case "claude-marketplace":
      throw new ImportError('claude-marketplace is a batch source; use importMarketplace() / "import-marketplace"');
    case "internal-bundle":
      result = importInternalBundle(sourceRoot);
      break;
    case "unknown":
      throw new ImportError(
        "Unrecognized source format. Supported in phase 1: Claude Code plugin, Agent Skills, AGENTS.md, .mcp.json, MCP server.json, APM, canonical .pi/bundle.json",
      );
    default:
      throw new ImportError(`Unsupported format: ${String(format)}`);
  }

  result.report.source.digest = treeDigest(sourceRoot);
  return result;
}
