import type { Reporter } from "./report.ts";

const ALLOWED_AUTH = new Set(["none", "bearer", "oauth"]);
const ALLOWED_TRANSPORT = new Set(["stdio", "http", "sse"]);
const STRING_RECORD_KEYS = ["env", "headers"] as const;
const STRING_ARRAY_KEYS = ["args", "includeTools", "excludeTools"] as const;
const STRING_KEYS = ["command", "cwd", "url", "socket", "bearerToken", "bearerTokenEnv"] as const;
const NUMBER_KEYS = ["idleTimeout", "requestTimeoutMs", "toolTimeoutMs"] as const;
const PASSTHROUGH_KEYS = [
  "oauth",
  "lifecycle",
  "protocolVersion",
  "tasks",
  "inheritEnv",
  "caFile",
  "requestHeadersCommand",
  "literalEnv",
  "clientMetadataUrl",
  "toolPrefix",
  "exposeResources",
  "debug",
  "trace",
] as const;

export interface NormalizedMcpResult {
  entry?: Record<string, unknown>;
  problems: string[];
  droppedKeys: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Map one external MCP server definition (Claude `.mcp.json`, plugin
 * `mcpServers`, or an MCP Registry remote) to pi-web's `ServerEntry` shape.
 *
 * pi-web accepts unknown fields, but we still drop fields we do not understand
 * and report them instead of silently forwarding host-specific options.
 */
export function normalizeMcpServerEntry(raw: unknown): NormalizedMcpResult {
  const problems: string[] = [];
  const droppedKeys: string[] = [];
  if (!isRecord(raw)) {
    return { problems: ["server definition must be an object"], droppedKeys };
  }

  const entry: Record<string, unknown> = {};
  const known = new Set<string>([
    ...STRING_KEYS,
    ...STRING_ARRAY_KEYS,
    ...STRING_RECORD_KEYS,
    ...NUMBER_KEYS,
    ...PASSTHROUGH_KEYS,
    "type",
    "transport",
    "auth",
    "disabled",
    "directTools",
  ]);

  for (const key of STRING_KEYS) {
    if (key in raw) {
      if (typeof raw[key] === "string") entry[key] = raw[key];
      else problems.push(`${key} must be a string`);
    }
  }
  for (const key of STRING_ARRAY_KEYS) {
    if (key in raw) {
      if (Array.isArray(raw[key]) && raw[key].every((item) => typeof item === "string")) entry[key] = raw[key];
      else problems.push(`${key} must be a string array`);
    }
  }
  for (const key of STRING_RECORD_KEYS) {
    if (key in raw) {
      const value = raw[key];
      if (isRecord(value) && Object.values(value).every((item) => typeof item === "string")) {
        entry[key] = value;
      } else {
        problems.push(`${key} must be an object of string values`);
      }
    }
  }
  for (const key of NUMBER_KEYS) {
    if (key in raw) {
      if (typeof raw[key] === "number" && Number.isFinite(raw[key])) entry[key] = raw[key];
      else problems.push(`${key} must be a number`);
    }
  }
  for (const key of PASSTHROUGH_KEYS) {
    if (key in raw) entry[key] = raw[key];
  }
  if ("auth" in raw) {
    if (typeof raw.auth === "string" && ALLOWED_AUTH.has(raw.auth)) entry.auth = raw.auth;
    else problems.push("auth must be none / bearer / oauth");
  }
  if ("disabled" in raw) {
    if (typeof raw.disabled === "boolean") entry.disabled = raw.disabled;
    else problems.push("disabled must be a boolean");
  }
  if ("directTools" in raw) {
    const directTools = raw.directTools;
    if (typeof directTools === "boolean" || (Array.isArray(directTools) && directTools.every((item) => typeof item === "string"))) {
      entry.directTools = directTools;
    } else {
      problems.push("directTools must be a boolean or string array");
    }
  }

  let transport: string | undefined;
  if ("transport" in raw) {
    if (typeof raw.transport === "string" && ALLOWED_TRANSPORT.has(raw.transport)) transport = raw.transport;
    else problems.push("transport must be stdio / http / sse");
  }
  if ("type" in raw) {
    // Claude Code uses `type: "http" | "sse" | "stdio"`; pi-web calls the same
    // concept `transport` and only needs it for the non-default transports.
    if (typeof raw.type === "string" && ALLOWED_TRANSPORT.has(raw.type)) {
      if (!transport && raw.type !== "stdio") transport = raw.type;
    } else {
      problems.push(`unsupported MCP type: ${String(raw.type)}`);
    }
  }
  if (transport) entry.transport = transport;

  for (const key of Object.keys(raw)) {
    if (!known.has(key)) droppedKeys.push(key);
  }

  const hasEndpoint = typeof entry.command === "string" || typeof entry.url === "string" || typeof entry.socket === "string";
  if (!hasEndpoint) problems.push("missing command (stdio), url (http), or socket (stdio)");
  if (problems.length > 0) {
    return { problems, droppedKeys };
  }
  return { entry, problems, droppedKeys };
}

/** Warn about Claude-only template variables that pi-web does not resolve. */
export function mcpPlaceholderFindings(entry: unknown, serverName: string, reporter: Reporter): void {
  const text = JSON.stringify(entry ?? {});
  const placeholders = ["CLAUDE_PLUGIN_ROOT", "CLAUDE_PLUGIN_DATA", "CLAUDE_PROJECT_DIR"].filter((name) => text.includes(name));
  if (placeholders.length > 0) {
    reporter.warn(
      "mcp-claude-placeholder-needs-review",
      `MCP server "${serverName}" uses ${placeholders.join(", ")}; pi-web does not resolve these Claude variables. Replace them with explicit paths or environment variables before publishing.`,
      undefined,
      { server: serverName, placeholders },
    );
  }
}

export function normalizeMcpServersMap(
  raw: Record<string, unknown>,
  reporter: Reporter,
  options: { sourceLabel: string },
): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const [name, value] of Object.entries(raw)) {
    if (!/^[A-Za-z0-9_-]+$/.test(name)) {
      reporter.warn(
        "mcp-server-name-invalid",
        `MCP server name "${name}" is not valid for pi (letters, digits, "_" and "-" only); skipped`,
        undefined,
        { server: name, source: options.sourceLabel },
      );
      continue;
    }
    const normalized = normalizeMcpServerEntry(value);
    for (const problem of normalized.problems) {
      reporter.finding("error", "mcp-server-invalid", `MCP server "${name}": ${problem}`, undefined, {
        server: name,
        source: options.sourceLabel,
      });
    }
    for (const dropped of normalized.droppedKeys) {
      reporter.warn(
        "mcp-field-dropped",
        `MCP server "${name}": dropped unsupported field "${dropped}" (from ${options.sourceLabel})`,
        undefined,
        { server: name, field: dropped },
      );
    }
    if (normalized.entry) {
      mcpPlaceholderFindings(normalized.entry, name, reporter);
      out[name] = normalized.entry;
    }
  }
  return out;
}
