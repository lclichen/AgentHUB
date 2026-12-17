import { addFile, copyTree, fileExists, isDirectory, isFile, jsonText } from "./common.ts";
import { normalizeMcpServersMap } from "../mcp-normalize.ts";
import { parseFrontmatter } from "../frontmatter.ts";
import {
  asStringArray,
  normalizeBundleName,
  normalizeTags,
  normalizeVersion,
  parseJsonText,
  truncateText,
} from "../normalize.ts";
import { normalizeBundlePath, readText, walkFiles } from "../paths.ts";
import { Reporter } from "../report.ts";
import {
  ImportError,
  type CanonicalBundleDraft,
  type ImportResult,
} from "../types.ts";

const MANIFEST_PATH = ".claude-plugin/plugin.json";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pathList(value: unknown, fallback: string[]): string[] {
  if (typeof value === "string" && value.trim()) return [value.trim()];
  if (Array.isArray(value)) {
    const list = value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
    if (list.length > 0) return list.map((item) => item.trim());
  }
  return fallback;
}

/**
 * Import a Claude Code plugin directory (`.claude-plugin/plugin.json`) into a
 * canonical bundle draft. Unsupported Claude-only capabilities are reported,
 * never executed or silently copied.
 */
export function importClaudePlugin(root: string): ImportResult {
  const reporter = new Reporter({ format: "claude-plugin", sourcePath: root });
  const { files, skipped } = walkFiles(root);
  for (const item of skipped) {
    reporter.warn("source-entry-skipped", `Skipped ${item.reason} entry: ${item.path}`, item.path);
  }

  if (!files.includes(MANIFEST_PATH)) {
    throw new ImportError(`Claude plugin manifest not found: ${MANIFEST_PATH}`);
  }
  const manifestRaw = parseJsonText(readText(root, MANIFEST_PATH), MANIFEST_PATH);
  if (!isRecord(manifestRaw)) throw new ImportError(`${MANIFEST_PATH} must contain a JSON object`);
  const manifest = manifestRaw;

  if (typeof manifest.name !== "string" || !manifest.name.trim()) {
    throw new ImportError(`${MANIFEST_PATH} is missing required field "name"`);
  }
  const normalizedName = normalizeBundleName(manifest.name);
  if (normalizedName.changed) {
    reporter.adapted("name", `normalized plugin name "${manifest.name}" -> "${normalizedName.name}"`);
    reporter.warn(
      "name-normalized",
      `Plugin name "${manifest.name}" was normalized to "${normalizedName.name}" to satisfy pi-web bundle naming rules`,
      MANIFEST_PATH,
      { original: manifest.name, normalized: normalizedName.name },
    );
  }
  const version = normalizeVersion(manifest.version);
  if (version.warning) reporter.warn("version-needs-review", version.warning, MANIFEST_PATH);

  const title =
    (typeof manifest.displayName === "string" && manifest.displayName.trim()) ||
    normalizedName.name;
  if (typeof manifest.displayName === "string" && manifest.displayName.trim()) {
    reporter.adapted("displayName", `displayName -> title ("${manifest.displayName.trim()}")`);
  }

  const description = truncateText(manifest.description, 2000);
  const tags = normalizeTags(manifest.keywords);
  const dependencies = asStringArray(manifest.dependencies);
  if (manifest.dependencies !== undefined && !dependencies) {
    if (isRecord(manifest.dependencies)) {
      const keys = Object.keys(manifest.dependencies);
      if (keys.length > 0) {
        reporter.warn(
          "dependencies-object-unsupported",
          "Plugin dependencies is an object; keys were not copied automatically — review before publishing",
          MANIFEST_PATH,
          { keys },
        );
      }
    } else {
      reporter.warn("dependencies-unsupported", "Plugin dependencies is not a string array and was ignored", MANIFEST_PATH);
    }
  }

  const draft: CanonicalBundleDraft = {
    format: "claude-plugin",
    package: {
      name: normalizedName.name,
      title,
      ...(description ? { description } : {}),
      version: version.version,
      channel: "stable",
      ...(dependencies ? { dependencies } : {}),
      ...(tags ? { tags } : {}),
      installTarget: "slot",
      source: {
        format: "claude-code-plugin",
        originalName: manifest.name.trim(),
        ...(typeof manifest.version === "string" && manifest.version.trim()
          ? { originalVersion: manifest.version.trim() }
          : {}),
      },
    },
    files: [],
  };
  reporter.setPackage(draft.package);
  const accounted = new Set<string>([MANIFEST_PATH]);

  const reportCopied = (prefix: string): void => {
    for (const file of files) {
      if (file === prefix || file.startsWith(`${prefix}/`)) accounted.add(file);
    }
  };

  const copyCategory = (
    rawPaths: unknown,
    defaults: string[],
    targetRoot: string,
    kind: string,
    fileMapper?: (sourcePath: string, base: string) => string,
  ): void => {
    const explicit = rawPaths !== undefined;
    const sources = pathList(rawPaths, defaults);
    for (const rawSource of sources) {
      let source: string;
      try {
        source = normalizeBundlePath(rawSource);
      } catch (error) {
        reporter.warn("component-path-invalid", error instanceof Error ? error.message : String(error), MANIFEST_PATH, {
          component: kind,
          path: rawSource,
        });
        continue;
      }
      const target = normalizeBundlePath(`${targetRoot}/${source.split("/").pop() ?? source}`);
      if (isDirectory(root, source)) {
        copyTree({ root, files, fromPrefix: source, toPrefix: targetRoot, kind, draft, reporter });
        reportCopied(source);
      } else if (isFile(root, source)) {
        if (!fileMapper) {
          reporter.warn("component-file-unsupported", `${kind} component path "${source}" is a file; only directories are imported`, source);
          accounted.add(source);
          continue;
        }
        const mappedPath = fileMapper(source, targetRoot);
        addFile(draft, mappedPath, readText(root, source));
        reporter.mapped(source, mappedPath, kind);
        accounted.add(source);
      } else if (explicit) {
        reporter.warn("component-path-missing", `${kind} path "${source}" declared in plugin.json does not exist`, MANIFEST_PATH, {
          component: kind,
          path: source,
        });
      }
    }
  };

  const markdownFile = (source: string, targetRoot: string): string => {
    const base = source.split("/").pop() ?? "command.md";
    return normalizeBundlePath(`${targetRoot}/${base.endsWith(".md") ? base : `${base}.md`}`);
  };

  copyCategory(manifest.skills, ["skills"], ".pi/skills", "skill");
  copyCategory(manifest.commands, ["commands"], ".pi/prompts", "prompt", markdownFile);
  copyCategory(manifest.agents, ["agents"], ".pi/agents", "subagent", markdownFile);

  // Validate skill frontmatter so missing/invalid metadata reaches the import report.
  for (const added of draft.files.filter((file) => file.path.endsWith("/SKILL.md"))) {
    if (typeof added.content !== "string") continue;
    const parsed = parseFrontmatter(added.content);
    if (parsed.error) {
      reporter.warn("skill-frontmatter-invalid", `Skill frontmatter: ${parsed.error}`, added.path);
    } else if (!parsed.frontmatter) {
      reporter.warn("skill-frontmatter-missing", "SKILL.md has no YAML frontmatter; pi skill discovery needs name/description", added.path);
    } else {
      if (typeof parsed.frontmatter.name !== "string" || !parsed.frontmatter.name.trim()) {
        reporter.warn("skill-name-missing", "SKILL.md frontmatter is missing name", added.path);
      }
      if (typeof parsed.frontmatter.description !== "string" || !parsed.frontmatter.description.trim()) {
        reporter.warn("skill-description-missing", "SKILL.md frontmatter is missing description", added.path);
      }
    }
  }

  // MCP: merge inline manifest.mcpServers with a root .mcp.json (if any).
  const mergedServers: Record<string, unknown> = {};
  let hadMcpSource = false;
  const mergeServersObject = (value: Record<string, unknown>, label: string): void => {
    hadMcpSource = true;
    for (const [name, entry] of Object.entries(value)) {
      if (name in mergedServers) {
        reporter.warn("mcp-server-shadowed", `MCP server "${name}" from ${label} replaces an earlier definition`, label);
      }
      mergedServers[name] = entry;
    }
  };
  const readMcpDocument = (sourcePath: string, label: string): void => {
    const parsed = parseJsonText(readText(root, sourcePath), sourcePath);
    if (!isRecord(parsed)) {
      reporter.warn("mcp-file-invalid", `${label} must contain a JSON object`, sourcePath);
      accounted.add(sourcePath);
      return;
    }
    if (typeof parsed.mcpServers === "string" || parsed.mcpServers === undefined) {
      reporter.warn("mcp-file-shape", `${label} has no mcpServers object; expected { mcpServers: { ... } }`, sourcePath);
      accounted.add(sourcePath);
      return;
    }
    if (!isRecord(parsed.mcpServers)) {
      reporter.warn("mcp-file-shape", `${label} mcpServers must be an object`, sourcePath);
      accounted.add(sourcePath);
      return;
    }
    mergeServersObject(parsed.mcpServers, label);
    accounted.add(sourcePath);
  };

  if (fileExists(root, ".mcp.json")) {
    readMcpDocument(".mcp.json", ".mcp.json");
    reporter.mapped(".mcp.json", ".pi/mcp.json", "mcp");
  }
  if (manifest.mcpServers !== undefined) {
    if (typeof manifest.mcpServers === "string") {
      try {
        const sourcePath = normalizeBundlePath(manifest.mcpServers);
        if (fileExists(root, sourcePath)) {
          readMcpDocument(sourcePath, sourcePath);
          reporter.mapped(sourcePath, ".pi/mcp.json", "mcp");
          accounted.add(sourcePath);
        } else {
          reporter.warn("mcp-path-missing", `plugin.json mcpServers path "${sourcePath}" does not exist`, MANIFEST_PATH);
        }
      } catch (error) {
        reporter.warn("mcp-path-invalid", error instanceof Error ? error.message : String(error), MANIFEST_PATH);
      }
    } else if (isRecord(manifest.mcpServers)) {
      mergeServersObject(manifest.mcpServers, MANIFEST_PATH);
      reporter.mapped(`${MANIFEST_PATH}#mcpServers`, ".pi/mcp.json", "mcp");
    } else {
      reporter.warn("mcp-shape-unsupported", "plugin.json mcpServers must be a path string or an object", MANIFEST_PATH);
    }
  }
  if (hadMcpSource || Object.keys(mergedServers).length > 0) {
    const normalizedServers = normalizeMcpServersMap(mergedServers, reporter, { sourceLabel: "Claude plugin" });
    addFile(draft, ".pi/mcp.json", jsonText({ mcpServers: normalizedServers }));
  }

  // AGENTS.md and readme.md are allowed root files in a pi-web bundle.
  if (files.includes("AGENTS.md") || files.includes("agents.md")) {
    const chosen = files.includes("AGENTS.md") ? "AGENTS.md" : "agents.md";
    if (files.includes("AGENTS.md") && files.includes("agents.md")) {
      reporter.warn("agents-md-duplicate", "Both AGENTS.md and agents.md exist; AGENTS.md wins", "agents.md");
      accounted.add("agents.md");
    }
    addFile(draft, "AGENTS.md", readText(root, chosen));
    reporter.mapped(chosen, "AGENTS.md", "instructions");
    accounted.add(chosen);
  }
  if (files.includes("README.md") || files.includes("readme.md")) {
    const chosen = files.includes("README.md") ? "README.md" : "readme.md";
    addFile(draft, "readme.md", readText(root, chosen));
    if (chosen !== "readme.md") reporter.adapted(chosen, "renamed to readme.md");
    reporter.mapped(chosen, "readme.md", "readme");
    accounted.add(chosen);
  }

  // Claude-only capabilities we intentionally do not import.
  const unsupportedCapabilities: Array<{ label: string; prefixes: string[]; manifestValue?: unknown }> = [
    { label: "hooks", prefixes: ["hooks/"], manifestValue: manifest.hooks },
    { label: "lspServers", prefixes: [".lsp.json"], manifestValue: manifest.lspServers },
    { label: "outputStyles", prefixes: ["output-styles/"], manifestValue: manifest.outputStyles },
    { label: "monitors", prefixes: ["monitors/"], manifestValue: manifest.monitors },
    { label: "themes", prefixes: ["themes/"], manifestValue: manifest.themes },
    { label: "workflows", prefixes: ["workflows/"], manifestValue: manifest.workflows },
    { label: "evals", prefixes: ["evals/"], manifestValue: manifest.evals },
  ];
  for (const capability of unsupportedCapabilities) {
    const presentFiles = files.filter((file) =>
      capability.prefixes.some((prefix) => file === prefix || file.startsWith(prefix)),
    );
    const declared = capability.manifestValue !== undefined && capability.manifestValue !== null;
    if (!declared && presentFiles.length === 0) continue;
    reporter.unsupported(capability.label, `Claude Code ${capability.label} is not supported by pi-web bundles; not imported`);
    reporter.warn(
      "claude-capability-unsupported",
      `Claude Code capability "${capability.label}" is present but has no pi-web bundle equivalent; it was not copied`,
      capability.label,
    );
    for (const file of presentFiles) accounted.add(file);
  }

  if (manifest.userConfig && isRecord(manifest.userConfig) && Object.keys(manifest.userConfig).length > 0) {
    reporter.unsupported(
      `${MANIFEST_PATH}#userConfig`,
      "Claude plugin userConfig has no automatic pi-web config mapping; configure values manually",
    );
    reporter.warn(
      "claude-user-config-needs-review",
      "Plugin userConfig was not converted; map required options to pi-web configFiles or document them for users",
      MANIFEST_PATH,
      { keys: Object.keys(manifest.userConfig) },
    );
  }

  const metadataFields = ["author", "homepage", "repository", "license", "icon", "types", "engines"];
  const presentMetadata = metadataFields.filter((key) => manifest[key] !== undefined);
  if (presentMetadata.length > 0) {
    reporter.info(
      "claude-metadata-recorded-in-report",
      `Plugin metadata not represented in bundle v3: ${presentMetadata.join(", ")}`,
      MANIFEST_PATH,
      { fields: presentMetadata },
    );
  }

  for (const file of files) {
    if (accounted.has(file)) continue;
    reporter.unsupported(file, "unmapped file from Claude plugin");
  }

  // Ensure every imported file passes the path rule before anyone writes it.
  for (const file of draft.files) normalizeBundlePath(file.path);

  return { draft, report: reporter.finalize() };
}
