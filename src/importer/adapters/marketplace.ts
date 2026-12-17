import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { importDirectory } from "../directory.ts";
import { parseJsonText } from "../normalize.ts";
import { normalizeBundlePath } from "../paths.ts";
import { ImportError } from "../types.ts";
import type { MarketplaceEntryResult, MarketplaceImportResult } from "../batch.ts";

const MARKETPLACE_PATH = ".claude-plugin/marketplace.json";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith(sep) && !rel.includes(`..${sep}`));
}

interface ResolvedSource {
  kind: "local" | "external" | "invalid";
  path?: string;
  ref: string;
  error?: string;
}

/** Only local relative plugin sources are imported; remote sources are reported for manual resolution. */
function resolveSource(root: string, source: unknown): ResolvedSource {
  let candidate: string | undefined;
  if (typeof source === "string") {
    const trimmed = source.trim();
    if (!trimmed) return { kind: "invalid", ref: "", error: "empty source" };
    if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) || trimmed.startsWith("git@")) {
      return { kind: "external", ref: trimmed, error: "external marketplace source is not fetched automatically" };
    }
    candidate = trimmed;
  } else if (isRecord(source)) {
    const kind = typeof source.source === "string" ? source.source : typeof source.type === "string" ? source.type : "";
    const pathValue = typeof source.path === "string" ? source.path : typeof source.dir === "string" ? source.dir : undefined;
    if ((kind === "local" || kind === "path" || kind === "" || kind === "relative") && pathValue) {
      candidate = pathValue;
    } else {
      const label =
        (typeof source.repo === "string" && source.repo) ||
        (typeof source.url === "string" && source.url) ||
        (typeof source.package === "string" && source.package) ||
        (typeof source.command === "string" && source.command) ||
        JSON.stringify(source);
      return { kind: "external", ref: label, error: `external marketplace source (${kind || "unknown"}) is not fetched automatically` };
    }
  } else {
    return { kind: "invalid", ref: String(source), error: "unsupported source shape" };
  }

  try {
    const safe = normalizeBundlePath(candidate);
    const rootReal = realpathSync(root);
    const target = resolve(rootReal, ...safe.split("/"));
    if (!isInside(rootReal, target)) return { kind: "invalid", ref: candidate, error: "source escapes marketplace root" };
    if (!existsSync(target)) return { kind: "invalid", ref: candidate, error: `local source does not exist: ${safe}` };
    const stat = statSync(target);
    if (!stat.isDirectory()) return { kind: "invalid", ref: candidate, error: `local source is not a directory: ${safe}` };
    const targetReal = realpathSync(target);
    if (!isInside(rootReal, targetReal)) return { kind: "invalid", ref: candidate, error: "source symlink escapes marketplace root" };
    return { kind: "local", path: targetReal, ref: candidate };
  } catch (error) {
    return { kind: "invalid", ref: candidate, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Import a Claude Code marketplace directory. Only local plugin sources under
 * the marketplace root are imported; github/git/url/npm/command/archive sources
 * are reported as skipped (never fetched or executed) for explicit follow-up.
 */
export function importMarketplace(root: string): MarketplaceImportResult {
  const manifestPath = join(root, ...MARKETPLACE_PATH.split("/"));
  if (!existsSync(manifestPath)) throw new ImportError(`Marketplace manifest not found: ${MARKETPLACE_PATH}`);
  const parsed = parseJsonText(readFileSync(manifestPath, "utf8"), MARKETPLACE_PATH);
  if (!isRecord(parsed)) throw new ImportError(`${MARKETPLACE_PATH} must contain a JSON object`);
  if (typeof parsed.name !== "string" || !parsed.name.trim()) {
    throw new ImportError(`${MARKETPLACE_PATH} is missing required field "name"`);
  }
  if (!Array.isArray(parsed.plugins)) throw new ImportError(`${MARKETPLACE_PATH} must contain a plugins array`);

  const warnings: string[] = [];
  const entries: MarketplaceEntryResult[] = [];
  parsed.plugins.forEach((rawPlugin, index) => {
    if (!isRecord(rawPlugin)) {
      entries.push({
        name: `plugins[${index}]`,
        sourceKind: "invalid",
        sourceRef: "",
        status: "failed",
        error: "marketplace plugin entry must be an object",
      });
      return;
    }
    const entryName =
      (typeof rawPlugin.name === "string" && rawPlugin.name.trim()) || `plugin-${index + 1}`;
    const resolved = resolveSource(root, rawPlugin.source);
    if (resolved.kind !== "local" || !resolved.path) {
      const status = resolved.kind === "external" ? "skipped" : "failed";
      entries.push({
        name: entryName,
        sourceKind: resolved.kind === "external" ? "external" : "invalid",
        sourceRef: resolved.ref,
        status,
        error: resolved.error,
      });
      if (status === "skipped") warnings.push(`${entryName}: ${resolved.error} (${resolved.ref})`);
      return;
    }
    try {
      const result = importDirectory(resolved.path);
      entries.push({
        name: entryName,
        sourceKind: "local",
        sourceRef: resolved.ref,
        status: "imported",
        result,
      });
    } catch (error) {
      entries.push({
        name: entryName,
        sourceKind: "local",
        sourceRef: resolved.ref,
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  return {
    schemaVersion: 1,
    format: "claude-marketplace",
    generatedAt: new Date().toISOString(),
    marketplace: {
      name: parsed.name.trim(),
      ...(typeof parsed.owner === "string" && parsed.owner.trim() ? { owner: parsed.owner.trim() } : {}),
      pluginCount: parsed.plugins.length,
    },
    entries,
    warnings,
  };
}

export { MARKETPLACE_PATH };
