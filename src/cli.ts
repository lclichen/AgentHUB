#!/usr/bin/env node
import { readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import {
  detectFormat,
  importDirectory,
  importMarketplace,
  importZipBuffer,
  writeBundleDraft,
} from "./importer/index.ts";
import type { ImportFormat, ImportReport, ImportResult } from "./importer/types.ts";
import { ImportError } from "./importer/types.ts";
import { validateBundleDirectory } from "./validate.ts";

const USAGE = `AgentHUB CLI (phase 1)

Usage:
  agenthub import <sourceDir|source.zip> --out <dir> [--format <fmt>] [--force] [--dry-run] [--json] [--strict]
  agenthub import-marketplace <sourceDir> --out <dir> [--force] [--json] [--strict]
  agenthub detect <sourceDir>
  agenthub validate <bundleDir>
  agenthub serve [--port 8791] [--data <dir>] [--host 127.0.0.1]
  agenthub --help

Supported import formats:
  claude-plugin   .claude-plugin/plugin.json + skills/ commands/ agents/ .mcp.json
  agent-skill     one SKILL.md at root, or <name>/SKILL.md directories
  agents-md       AGENTS.md / agents.md
  mcp-config      .mcp.json
  mcp-registry    server.json (remotes mapped; packages reported for manual mapping)
  apm             apm.yml (+ local skills, .mcp.json / dependencies.mcp)
  zip sources are extracted safely then auto-detected (wrapper directory stripped)

Marketplace:
  Claude Code marketplace.json entries with local relative sources are imported;
  external github/git/url/npm/command sources are reported as skipped.
`;

const VALUE_FLAGS = new Set(["out", "format", "port", "data", "host"]);

interface ParsedArgs {
  positionals: string[];
  flags: Map<string, string | true>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string | true>();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[index + 1];
    if (VALUE_FLAGS.has(key) && next !== undefined && !next.startsWith("--")) {
      flags.set(key, next);
      index += 1;
    } else {
      flags.set(key, true);
    }
  }
  return { positionals, flags };
}

function printHumanReport(report: ImportReport, output?: string): void {
  console.log(`Detected format: ${report.detectedFormat}`);
  console.log(`Package:         ${report.package.name}@${report.package.version} (${report.package.title})`);
  console.log(`Source digest:   ${report.source.digest ?? "(n/a)"}`);
  console.log(`Mapped files:    ${report.mapped.length}`);
  console.log(`Adapted:         ${report.adapted.length}`);
  console.log(`Unsupported:     ${report.unsupported.length}`);
  console.log(`Requires review: ${report.requiresReview ? "YES" : "no"}`);
  for (const finding of report.findings) {
    if (finding.severity === "info") continue;
    console.log(`  [${finding.severity}] ${finding.code}: ${finding.message}${finding.path ? ` (${finding.path})` : ""}`);
  }
  for (const entry of report.unsupported.slice(0, 20)) {
    console.log(`  [unsupported] ${entry.path}: ${entry.what}`);
  }
  if (report.unsupported.length > 20) console.log(`  ... ${report.unsupported.length - 20} more unsupported entries in JSON report`);
  if (output) console.log(`Output:          ${output}`);
}

function readSource(source: string): { kind: "dir"; path: string } | { kind: "zip"; buffer: Uint8Array; filename: string } {
  const stats = statSync(source);
  if (stats.isDirectory()) return { kind: "dir", path: source };
  if (stats.isFile() && /\.zip$/i.test(source)) {
    return { kind: "zip", buffer: readFileSync(source), filename: basename(source) };
  }
  throw new Error(`Source must be a directory or .zip file: ${source}`);
}

async function importOne(source: string, formatFlag?: string): Promise<ImportResult> {
  const format = formatFlag as ImportFormat | undefined;
  const input = readSource(source);
  if (input.kind === "zip") {
    return importZipBuffer(input.buffer, { filename: input.filename, ...(format ? { format } : {}) });
  }
  return importDirectory(input.path, format ? { format } : {});
}

async function runImport(args: ParsedArgs): Promise<number> {
  const source = args.positionals[0];
  const out = args.flags.get("out");
  if (!source || typeof out !== "string") {
    console.error("import requires <sourceDir|source.zip> and --out <dir>");
    return 2;
  }
  const formatFlag = args.flags.get("format");
  if (formatFlag !== undefined && typeof formatFlag !== "string") {
    console.error("--format requires a value");
    return 2;
  }
  try {
    const result = await importOne(source, formatFlag);
    let output: string | undefined;
    if (!args.flags.has("dry-run")) {
      const written = writeBundleDraft(result.draft, out, { force: args.flags.has("force") });
      output = written.outDir;
    }
    if (args.flags.has("json")) {
      console.log(JSON.stringify({ report: result.report, output: output ?? null }, null, 2));
    } else {
      printHumanReport(result.report, output);
    }
    if (args.flags.has("strict") && result.report.requiresReview) return 1;
    return 0;
  } catch (error) {
    if (error instanceof ImportError) {
      console.error(`Import failed: ${error.message}`);
      for (const finding of error.findings) console.error(`  [${finding.severity}] ${finding.code}: ${finding.message}`);
      return 1;
    }
    console.error(`Import failed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

function runMarketplaceImport(args: ParsedArgs): number {
  const source = args.positionals[0];
  const out = args.flags.get("out");
  if (!source || typeof out !== "string") {
    console.error("import-marketplace requires <sourceDir> and --out <dir>");
    return 2;
  }
  try {
    const result = importMarketplace(source);
    const outputs: Record<string, string> = {};
    for (const entry of result.entries) {
      if (entry.status !== "imported" || !entry.result) continue;
      const target = join(out, entry.result.draft.package.name);
      writeBundleDraft(entry.result.draft, target, { force: args.flags.has("force") });
      outputs[entry.name] = target;
    }
    if (args.flags.has("json")) {
      console.log(JSON.stringify({ marketplace: result, outputs }, null, 2));
    } else {
      console.log(`Marketplace: ${result.marketplace.name} (${result.marketplace.pluginCount} plugin entries)`);
      for (const entry of result.entries) {
        const target = outputs[entry.name];
        console.log(
          `  [${entry.status}] ${entry.name} (${entry.sourceKind}: ${entry.sourceRef})${entry.error ? ` — ${entry.error}` : ""}${target ? ` -> ${target}` : ""}`,
        );
      }
      for (const warning of result.warnings) console.log(`  warning: ${warning}`);
    }
    const hasFailure = result.entries.some((entry) => entry.status === "failed");
    const hasReview = result.entries.some(
      (entry) => entry.status !== "imported" || (entry.result?.report.requiresReview ?? false),
    );
    return args.flags.has("strict") && (hasFailure || hasReview) ? 1 : hasFailure ? 1 : 0;
  } catch (error) {
    console.error(`Marketplace import failed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

async function runServe(args: ParsedArgs): Promise<number> {
  const portValue = args.flags.get("port");
  const dataValue = args.flags.get("data");
  const hostValue = args.flags.get("host");
  const port = typeof portValue === "string" ? Number(portValue) : Number(process.env.AGENTHUB_PORT ?? 8791);
  const dataDir = typeof dataValue === "string" ? dataValue : process.env.AGENTHUB_DATA_DIR ?? join(process.cwd(), "data");
  const host = typeof hostValue === "string" ? hostValue : process.env.AGENTHUB_HOST ?? "127.0.0.1";
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    console.error(`Invalid port: ${String(portValue)}`);
    return 2;
  }
  const { startServer } = await import("./server/app.ts");
  const server = await startServer({ port, host, dataDir });
  console.log(`AgentHUB listening on http://${host}:${server.port} (data: ${dataDir})`);
  const close = () => {
    void server.close().finally(() => process.exit(0));
  };
  process.on("SIGINT", close);
  process.on("SIGTERM", close);
  await new Promise<void>(() => {});
  return 0;
}

async function main(argv: string[]): Promise<number> {
  const command = argv[0];
  if (!command || command === "--help" || command === "-h" || command === "help") {
    console.log(USAGE);
    return 0;
  }
  const args = parseArgs(argv.slice(1));
  if (command === "detect") {
    const source = args.positionals[0];
    if (!source) {
      console.error("detect requires <sourceDir>");
      return 2;
    }
    try {
      const stats = statSync(source);
      if (stats.isFile() && /\.zip$/i.test(source)) console.log("zip");
      else console.log(detectFormat(source));
      return 0;
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return 1;
    }
  }
  if (command === "import") return runImport(args);
  if (command === "import-marketplace") return runMarketplaceImport(args);
  if (command === "serve") return runServe(args);
  if (command === "validate") {
    const dir = args.positionals[0];
    if (!dir) {
      console.error("validate requires <bundleDir>");
      return 2;
    }
    const result = validateBundleDirectory(dir);
    if (args.flags.has("json")) console.log(JSON.stringify(result, null, 2));
    else if (result.ok) console.log(`OK: ${result.packageName}@${result.version}`);
    else {
      console.error("INVALID bundle:");
      for (const problem of result.problems) console.error(`  - ${problem}`);
    }
    return result.ok ? 0 : 1;
  }
  console.error(`Unknown command: ${command}`);
  console.error(USAGE);
  return 2;
}

process.exitCode = await main(process.argv.slice(2));
