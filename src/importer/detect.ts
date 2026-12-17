import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ImportFormat } from "./types.ts";

function isFile(root: string, relativePath: string): boolean {
  try {
    return statSync(join(root, relativePath)).isFile();
  } catch {
    return false;
  }
}

function isDirectory(root: string, relativePath: string): boolean {
  try {
    return statSync(join(root, relativePath)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Sniff the external format from marker files. Detection is deliberately
 * marker-based (never content-guessed); an unknown tree is reported as
 * `unknown` and the CLI asks for an explicit adapter.
 */
export function detectFormat(root: string): ImportFormat {
  if (!existsSync(root) || !statSync(root).isDirectory()) return "unknown";
  if (isFile(root, ".pi/bundle.json")) return "internal-bundle";
  if (isFile(root, ".claude-plugin/plugin.json")) return "claude-plugin";
  if (isFile(root, ".claude-plugin/marketplace.json")) return "claude-marketplace";
  if (isFile(root, "apm.yml") || isFile(root, "apm.lock.yaml")) return "apm";
  if (isFile(root, "SKILL.md")) return "agent-skill";
  if (isFile(root, "AGENTS.md") || isFile(root, "agents.md")) return "agents-md";
  try {
    const entries = readdirSync(root, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name === ".claude-plugin" || entry.name === ".git" || entry.name === "node_modules") continue;
      if (isFile(root, join(entry.name, "SKILL.md"))) return "agent-skill";
    }
  } catch {
    // fall through
  }
  if (isDirectory(root, "skills")) {
    try {
      for (const entry of readdirSync(join(root, "skills"), { withFileTypes: true })) {
        if (entry.isDirectory() && isFile(root, join("skills", entry.name, "SKILL.md"))) {
          return "agent-skill";
        }
      }
    } catch {
      // fall through
    }
  }
  if (isFile(root, "server.json")) return "mcp-registry";
  if (isFile(root, ".mcp.json")) return "mcp-config";
  return "unknown";
}
