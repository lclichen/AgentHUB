import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { load as parseYaml } from "js-yaml";
import { addFile, isDirectory, isFile, jsonText } from "./common.ts";
import { importAgentSkills } from "./agent-skills.ts";
import { normalizeMcpServersMap } from "../mcp-normalize.ts";
import {
  normalizeBundleName,
  normalizeTags,
  normalizeVersion,
  parseJsonText,
  truncateText,
} from "../normalize.ts";
import { normalizeBundlePath, readText, walkFiles } from "../paths.ts";
import { Reporter } from "../report.ts";
import { ImportError, type CanonicalBundleDraft, type ImportResult } from "../types.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith(sep) && !rel.includes(`..${sep}`));
}

export function parseYamlFile(root: string, relativePath: string): unknown {
  const text = readText(root, relativePath);
  try {
    return parseYaml(text);
  } catch (error) {
    throw new ImportError(`${relativePath} is not valid YAML: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Import a Microsoft APM / OpenAPM package directory.
 *
 * Supported in this phase: package metadata from apm.yml, local skill sources
 * (root `skills/` and local `dependencies.apm[].path`), MCP configurations from
 * `.mcp.json` or inline `dependencies.mcp`, and local lock/policy metadata in
 * the report. Remote git/npm/url dependencies are never fetched here; they are
 * reported as unsupported for explicit resolution.
 */
export function importApm(root: string, rootLabel = basename(root)): ImportResult {
  const reporter = new Reporter({ format: "apm", sourcePath: root });
  const { files, skipped } = walkFiles(root);
  for (const item of skipped) {
    reporter.warn("source-entry-skipped", `Skipped ${item.reason} entry: ${item.path}`, item.path);
  }
  if (!files.includes("apm.yml")) throw new ImportError("No apm.yml found in the source directory");
  const doc = parseYamlFile(root, "apm.yml");
  if (!isRecord(doc)) throw new ImportError("apm.yml must contain a YAML mapping");

  const rawName = typeof doc.name === "string" && doc.name.trim() ? doc.name.trim() : rootLabel;
  const normalizedName = normalizeBundleName(rawName, "apm");
  if (normalizedName.changed) {
    reporter.adapted("name", `APM name "${rawName}" -> bundle name "${normalizedName.name}"`);
  }
  const version = normalizeVersion(doc.version);
  if (version.warning) reporter.warn("version-needs-review", version.warning, "apm.yml");
  const description = truncateText(doc.description, 2000);
  const tags = normalizeTags(doc.keywords ?? doc.tags);

  const targets = Array.isArray(doc.targets) ? doc.targets.filter((target): target is string => typeof target === "string") : [];
  if (targets.length > 0 && !targets.some((target) => target.toLowerCase() === "pi")) {
    reporter.warn(
      "apm-target-pi-missing",
      `apm.yml targets (${targets.join(", ")}) do not list "pi"; imported anyway because the user requested pi format`,
      "apm.yml",
      { targets },
    );
  }

  const draft: CanonicalBundleDraft = {
    format: "apm",
    package: {
      name: normalizedName.name,
      title: rawName,
      ...(description ? { description } : {}),
      version: version.version,
      channel: "stable",
      ...(tags ? { tags } : {}),
      installTarget: "slot",
      source: {
        format: "apm",
        originalName: rawName,
        ...(typeof doc.version === "string" ? { originalVersion: doc.version } : {}),
      },
    },
    files: [],
  };
  reporter.setPackage(draft.package);
  const accounted = new Set<string>(["apm.yml"]);
  const markPrefix = (prefix: string): void => {
    for (const file of files) {
      if (file === prefix || file.startsWith(`${prefix}/`)) accounted.add(file);
    }
  };
  const mergeSkillDir = (dir: string, label: string): void => {
    const sub = importAgentSkills(dir, label);
    for (const file of sub.draft.files) addFile(draft, file.path, file.content);
    for (const entry of sub.report.mapped) {
      reporter.mapped(`${label}/${entry.from}`, entry.to, entry.kind);
    }
    for (const entry of sub.report.adapted) reporter.adapted(`${label}/${entry.path}`, entry.what);
    for (const finding of sub.report.findings) {
      reporter.finding(finding.severity, finding.code, finding.message, finding.path ? `${label}/${finding.path}` : undefined, finding.detail);
    }
    for (const entry of sub.report.unsupported) reporter.unsupported(`${label}/${entry.path}`, entry.what);
  };

  // Root-level skills/ collection (the common APM layout).
  if (files.some((file) => file.startsWith("skills/") && (file === "skills/SKILL.md" || file.endsWith("/SKILL.md")))) {
    mergeSkillDir(join(root, "skills"), "skills");
    markPrefix("skills");
  }

  const resolveLocalPath = (rawPath: string): string | undefined => {
    try {
      const safe = normalizeBundlePath(rawPath);
      const rootReal = realpathSync(root);
      const target = resolve(rootReal, ...safe.split("/"));
      if (!isInside(rootReal, target) || !existsSync(target) || !statSync(target).isDirectory()) return undefined;
      const real = realpathSync(target);
      if (!isInside(rootReal, real)) return undefined;
      return real;
    } catch {
      return undefined;
    }
  };

  const dependencies = isRecord(doc.dependencies) ? doc.dependencies : undefined;
  if (dependencies?.apm !== undefined) {
    const list = Array.isArray(dependencies.apm) ? dependencies.apm : [dependencies.apm];
    list.forEach((entry, index) => {
      const record = isRecord(entry) ? entry : undefined;
      let localPath: string | undefined;
      let label = `dependencies.apm[${index}]`;
      if (typeof entry === "string") {
        localPath = entry.startsWith(".") || entry.includes("/") ? resolveLocalPath(entry) : undefined;
        label = entry;
      } else if (record) {
        const pathValue = typeof record.path === "string" ? record.path : undefined;
        if (pathValue) localPath = resolveLocalPath(pathValue);
        if (typeof record.git === "string") {
          reporter.unsupported(label, `APM git dependency not fetched: ${record.git}`);
          reporter.warn("apm-external-dependency", `External git dependency "${record.git}" requires manual resolution`, "apm.yml");
          return;
        }
      }
      if (!localPath) {
        reporter.unsupported(label, "APM dependency is not a local directory and was not resolved automatically");
        reporter.warn(
          "apm-external-dependency",
          `APM dependency ${label} is not a local directory; resolve it manually`,
          "apm.yml",
        );
        return;
      }
      try {
        const hasSkills = walkFiles(localPath).files.some((file) => file === "SKILL.md" || file.endsWith("/SKILL.md"));
        if (hasSkills) {
          mergeSkillDir(localPath, label);
        } else {
          reporter.warn("apm-dependency-unmapped", `APM local dependency "${label}" has no SKILL.md`, "apm.yml");
          reporter.unsupported(label, "local APM dependency without recognisable skills");
        }
      } catch (error) {
        reporter.warn("apm-dependency-invalid", error instanceof Error ? error.message : String(error), "apm.yml");
        reporter.unsupported(label, "failed to read local APM dependency");
      }
    });
  }

  // MCP configs: root .mcp.json and/or inline dependencies.mcp.
  const rawServers: Record<string, unknown> = {};
  let hadMcp = false;
  const mergeServers = (map: Record<string, unknown>, label: string): void => {
    hadMcp = true;
    for (const [name, value] of Object.entries(map)) {
      if (name in rawServers) reporter.warn("mcp-server-shadowed", `MCP server "${name}" from ${label} replaces an earlier definition`, label);
      rawServers[name] = value;
    }
  };
  const mcpFile = files.includes(".mcp.json") ? ".mcp.json" : files.includes("mcp.json") ? "mcp.json" : undefined;
  if (mcpFile) {
    const parsed = parseJsonText(readText(root, mcpFile), mcpFile);
    if (isRecord(parsed) && isRecord(parsed.mcpServers)) {
      mergeServers(parsed.mcpServers, mcpFile);
      reporter.mapped(mcpFile, ".pi/mcp.json", "mcp");
    } else {
      reporter.warn("mcp-file-shape", `${mcpFile} must contain { mcpServers: { ... } }`, mcpFile);
    }
    accounted.add(mcpFile);
  }
  if (dependencies?.mcp !== undefined) {
    const mcp = dependencies.mcp;
    if (Array.isArray(mcp)) {
      for (const [index, entry] of mcp.entries()) {
        if (!isRecord(entry) || typeof entry.name !== "string" || !entry.name.trim()) {
          reporter.unsupported(`dependencies.mcp[${index}]`, "APM MCP entry is not an object with a name");
          continue;
        }
        const { name, ...server } = entry;
        mergeServers({ [name.trim()]: server }, `dependencies.mcp[${index}]`);
      }
    } else if (isRecord(mcp)) {
      if (isRecord(mcp.servers)) mergeServers(mcp.servers, "dependencies.mcp.servers");
      else mergeServers(mcp, "dependencies.mcp");
    } else {
      reporter.unsupported("dependencies.mcp", "unsupported APM MCP dependency shape");
      reporter.warn("apm-mcp-shape", "dependencies.mcp must be a server map or array", "apm.yml");
    }
    if (Object.keys(rawServers).length > 0) reporter.mapped("apm.yml#dependencies.mcp", ".pi/mcp.json", "mcp");
  }
  if (hadMcp || Object.keys(rawServers).length > 0) {
    const servers = normalizeMcpServersMap(rawServers, reporter, { sourceLabel: "APM" });
    addFile(draft, ".pi/mcp.json", jsonText({ mcpServers: servers }));
  }

  // Optional files with bundle equivalents.
  if (files.includes("AGENTS.md") || files.includes("agents.md")) {
    const chosen = files.includes("AGENTS.md") ? "AGENTS.md" : "agents.md";
    addFile(draft, "AGENTS.md", readText(root, chosen));
    reporter.mapped(chosen, "AGENTS.md", "instructions");
    accounted.add(chosen);
    if (files.includes("AGENTS.md") && files.includes("agents.md")) accounted.add("agents.md");
  }
  if (files.includes("README.md") || files.includes("readme.md")) {
    const chosen = files.includes("README.md") ? "README.md" : "readme.md";
    addFile(draft, "readme.md", readText(root, chosen));
    reporter.mapped(chosen, "readme.md", "readme");
    accounted.add(chosen);
  }

  // Lock/policy metadata is recorded in the report, not packaged.
  for (const metadataFile of ["apm.lock.yaml", "apm-policy.yml"] as const) {
    if (!files.includes(metadataFile)) continue;
    accounted.add(metadataFile);
    try {
      const parsed = parseYaml(metadataFile.endsWith(".lock.yaml") ? readText(root, metadataFile) : readText(root, metadataFile));
      const keys = isRecord(parsed) ? Object.keys(parsed) : [];
      reporter.info(
        metadataFile === "apm.lock.yaml" ? "apm-lock-noted" : "apm-policy-noted",
        `${metadataFile} parsed (${keys.length} top-level key(s)); it is not part of the pi-web bundle`,
        metadataFile,
        { keys },
      );
    } catch (error) {
      reporter.warn("apm-metadata-invalid", `${metadataFile} is not valid YAML: ${error instanceof Error ? error.message : String(error)}`, metadataFile);
    }
  }

  for (const file of files) {
    if (accounted.has(file)) continue;
    reporter.unsupported(file, "unmapped file in APM import");
  }
  void isDirectory;
  void isFile;
  return { draft, report: reporter.finalize() };
}
