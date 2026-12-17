/**
 * Shared types for the AgentHUB inbound-import pipeline.
 *
 * A draft is the canonical in-memory representation of a bundle after an
 * adapter mapped an external format. Nothing in a draft has been written to a
 * library or published yet; `writeBundleDraft()` writes it to an output
 * directory for inspection or later packaging with apkg-publisher.
 */

export type ImportFormat =
  | "claude-plugin"
  | "claude-marketplace"
  | "agent-skill"
  | "agents-md"
  | "mcp-config"
  | "mcp-registry"
  | "apm"
  | "internal-bundle"
  | "unknown";

export type FindingSeverity = "info" | "warning" | "error";

export interface ImportFinding {
  code: string;
  severity: FindingSeverity;
  message: string;
  path?: string;
  detail?: Record<string, unknown>;
}

export interface MappedEntry {
  from: string;
  to: string;
  kind: string;
}

export interface AdaptedEntry {
  path: string;
  what: string;
}

export interface UnsupportedEntry {
  path: string;
  what: string;
}

/** Provenance retained beside the canonical bundle declaration. */
export interface BundleSourceInfo {
  format: string;
  originalName?: string;
  originalVersion?: string;
  uri?: string;
}

export interface BundleConfigFileDraft {
  path: string;
  description?: string;
}

/**
 * Draft of the canonical `.pi/bundle.json` declaration. Field names and limits
 * follow pi-web bundle format v3 (`lib/project-config-bundle.ts`); `source` is
 * new in the AgentHUB draft v4 proposal and is not understood by pi-web yet.
 */
export interface BundleDeclarationDraft {
  name: string;
  title: string;
  description?: string;
  version: string;
  channel?: string;
  dependencies?: string[];
  tags?: string[];
  whenToUse?: string;
  installTarget?: "slot" | "root";
  prompts?: string[];
  configFiles?: Array<BundleConfigFileDraft | string>;
  source?: BundleSourceInfo;
}

export interface ImportedFile {
  /** POSIX-style path relative to the bundle root, e.g. `.pi/skills/x/SKILL.md`. */
  path: string;
  content: string | Uint8Array;
}

export interface CanonicalBundleDraft {
  format: ImportFormat;
  package: BundleDeclarationDraft;
  files: ImportedFile[];
}

export interface ImportReport {
  schemaVersion: 1;
  detectedFormat: ImportFormat;
  generatedAt: string;
  source: {
    path: string;
    digest?: string;
  };
  package: {
    name: string;
    version: string;
    title: string;
  };
  mapped: MappedEntry[];
  adapted: AdaptedEntry[];
  unsupported: UnsupportedEntry[];
  findings: ImportFinding[];
  requiresReview: boolean;
}

export interface ImportResult {
  draft: CanonicalBundleDraft;
  report: ImportReport;
}

export class ImportError extends Error {
  findings: ImportFinding[];

  constructor(message: string, findings: ImportFinding[] = []) {
    super(message);
    this.name = "ImportError";
    this.findings = findings;
  }
}

export interface ImportReportOptions {
  format: ImportFormat;
  sourcePath: string;
}
