#!/usr/bin/env node
import { detectFormat, importDirectory, writeBundleDraft } from "./importer/index.ts";
import type { ImportFormat, ImportReport } from "./importer/types.ts";
import { ImportError } from "./importer/types.ts";
import { validateBundleDirectory } from "./validate.ts";

const USAGE = `AgentHUB CLI (phase 0)

Usage:
  agenthub import <sourceDir> --out <dir> [--format <fmt>] [--force] [--dry-run] [--json] [--strict]
  agenthub detect <sourceDir>
  agenthub validate <bundleDir>
  agenthub --help

Supported import formats (directory input):
  claude-plugin   .claude-plugin/plugin.json + skills/ commands/ agents/ .mcp.json
  agent-skill     one SKILL.md at root, or <name>/SKILL.md directories
  agents-md       AGENTS.md / agents.md
  mcp-config      .mcp.json
  mcp-registry    server.json (remotes mapped; packages reported for manual mapping)
`;

const VALUE_FLAGS = new Set(["out", "format"]);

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

function runImport(args: ParsedArgs): number {
  const source = args.positionals[0];
  const out = args.flags.get("out");
  if (!source || typeof out !== "string") {
    console.error("import requires <sourceDir> and --out <dir>");
    return 2;
  }
  const formatFlag = args.flags.get("format");
  if (formatFlag !== undefined && typeof formatFlag !== "string") {
    console.error("--format requires a value");
    return 2;
  }
  try {
    const result = importDirectory(source, formatFlag ? { format: formatFlag as ImportFormat } : {});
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

function main(argv: string[]): number {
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
    console.log(detectFormat(source));
    return 0;
  }
  if (command === "import") return runImport(args);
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

process.exitCode = main(process.argv.slice(2));
