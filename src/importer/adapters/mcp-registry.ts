import { addFile, jsonText } from "./common.ts";
import { normalizeMcpServersMap } from "../mcp-normalize.ts";
import { normalizeBundleName, normalizeVersion, parseJsonText, truncateText } from "../normalize.ts";
import { readText, walkFiles } from "../paths.ts";
import { Reporter } from "../report.ts";
import { ImportError, type CanonicalBundleDraft, type ImportResult } from "../types.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function serverNameFromRegistryName(name: string, index: number): string {
  const tail = name.includes("/") ? name.slice(name.lastIndexOf("/") + 1) : name;
  const safe = tail.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "mcp";
  return index === 0 ? safe : `${safe}-${index + 1}`;
}

function remoteHeaders(raw: unknown, reporter: Reporter, label: string): Record<string, string> | undefined {
  if (raw === undefined) return undefined;
  if (isRecord(raw) && Object.values(raw).every((value) => typeof value === "string")) {
    return raw as Record<string, string>;
  }
  if (Array.isArray(raw)) {
    const out: Record<string, string> = {};
    for (const item of raw) {
      if (!isRecord(item) || typeof item.name !== "string") {
        reporter.warn("mcp-registry-header-unsupported", `${label}: header entry is not { name, value }`, undefined);
        continue;
      }
      if (typeof item.value === "string") out[item.name] = item.value;
      else {
        reporter.warn(
          "mcp-registry-header-requires-value",
          `${label}: header "${item.name}" has a structured value; configure it manually`,
          undefined,
          { header: item.name },
        );
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  reporter.warn("mcp-registry-header-unsupported", `${label}: unsupported headers shape`, undefined);
  return undefined;
}

/** Import an MCP Registry `server.json` document. */
export function importMcpRegistry(root: string): ImportResult {
  const reporter = new Reporter({ format: "mcp-registry", sourcePath: root });
  const { files, skipped } = walkFiles(root);
  for (const item of skipped) {
    reporter.warn("source-entry-skipped", `Skipped ${item.reason} entry: ${item.path}`, item.path);
  }
  if (!files.includes("server.json")) throw new ImportError("No server.json found in the source directory");
  const parsed = parseJsonText(readText(root, "server.json"), "server.json");
  if (!isRecord(parsed)) throw new ImportError("server.json must contain a JSON object");
  const registryName = typeof parsed.name === "string" ? parsed.name.trim() : "";
  if (!registryName) throw new ImportError("server.json is missing required field \"name\"");
  const version = normalizeVersion(parsed.version);
  if (version.warning) {
    reporter.warn("version-needs-review", version.warning, "server.json");
  }
  if (typeof parsed.version !== "string" || !/^\d+\.\d+\.\d+/.test(parsed.version.trim())) {
    reporter.warn("mcp-registry-version-range", "server.json version must be an exact version (not a range)", "server.json");
  }

  const normalizedBundleName = normalizeBundleName(registryName.replace(/\//g, "-"), "mcp");
  if (normalizedBundleName.changed) {
    reporter.adapted("name", `registry name "${registryName}" -> bundle name "${normalizedBundleName.name}"`);
  }

  const rawServers: Record<string, unknown> = {};
  const remotes = Array.isArray(parsed.remotes) ? parsed.remotes : [];
  remotes.forEach((raw, index) => {
    if (!isRecord(raw) || typeof raw.url !== "string" || !raw.url.trim()) {
      reporter.warn("mcp-registry-remote-invalid", `remotes[${index}] has no url`, "server.json");
      return;
    }
    const name = serverNameFromRegistryName(registryName, index);
    const headers = remoteHeaders(raw.headers, reporter, `remotes[${index}]`);
    const type = typeof raw.type === "string" ? raw.type : "";
    rawServers[name] = {
      url: raw.url.trim(),
      ...(type === "sse" ? { transport: "sse" } : {}),
      ...(headers ? { headers } : {}),
    };
  });
  const servers = normalizeMcpServersMap(rawServers, reporter, { sourceLabel: "server.json remotes" });

  const packages = Array.isArray(parsed.packages) ? parsed.packages : [];
  packages.forEach((raw, index) => {
    if (!isRecord(raw)) {
      reporter.unsupported(`packages[${index}]`, "MCP Registry package entry is not an object");
      return;
    }
    const registryType = typeof raw.registryType === "string" ? raw.registryType : "unknown";
    const identifier = typeof raw.identifier === "string" ? raw.identifier : "unknown";
    const label = `packages[${index}]`;
    reporter.unsupported(
      label,
      `${registryType} package "${identifier}" requires runtime installation; pi-web bundles use command/args or a remote URL`,
    );
    reporter.warn(
      "mcp-registry-package-needs-manual-mapping",
      `${label}: package ${registryType}:${identifier} was not converted to an MCP server entry`,
      "server.json",
      { registryType, identifier },
    );
  });
  if (remotes.length === 0 && packages.length > 0) {
    reporter.warn(
      "mcp-registry-no-remotes",
      "server.json only declares installable packages; .pi/mcp.json is empty until a runtime command is chosen",
      "server.json",
    );
  }

  const draft: CanonicalBundleDraft = {
    format: "mcp-registry",
    package: {
      name: normalizedBundleName.name,
      title:
        (typeof parsed.title === "string" && parsed.title.trim()) ||
        registryName,
      ...(truncateText(parsed.description, 2000) ? { description: truncateText(parsed.description, 2000) } : {}),
      version: version.version,
      channel: "stable",
      installTarget: "slot",
      source: { format: "mcp-registry", originalName: registryName, ...(parsed.version ? { originalVersion: String(parsed.version) } : {}) },
    },
    files: [],
  };
  reporter.setPackage(draft.package);
  addFile(draft, ".pi/mcp.json", jsonText({ mcpServers: servers }));
  reporter.mapped("server.json#remotes", ".pi/mcp.json", "mcp");

  for (const file of files) {
    if (file === "server.json") continue;
    reporter.unsupported(file, "unmapped file in MCP Registry import");
  }

  return { draft, report: reporter.finalize() };
}
