import type {
  AdaptedEntry,
  BundleDeclarationDraft,
  ImportFinding,
  ImportFormat,
  ImportReport,
  ImportReportOptions,
  MappedEntry,
  UnsupportedEntry,
} from "./types.ts";

export class Reporter {
  readonly report: ImportReport;

  constructor(options: ImportReportOptions) {
    this.report = {
      schemaVersion: 1,
      detectedFormat: options.format,
      generatedAt: new Date().toISOString(),
      source: { path: options.sourcePath },
      package: { name: "", version: "", title: "" },
      mapped: [],
      adapted: [],
      unsupported: [],
      findings: [],
      requiresReview: false,
    };
  }

  setPackage(pkg: Pick<BundleDeclarationDraft, "name" | "version" | "title">): void {
    this.report.package = { name: pkg.name, version: pkg.version, title: pkg.title };
  }

  mapped(from: string, to: string, kind: string): void {
    this.report.mapped.push({ from, to, kind });
  }

  adapted(path: string, what: string): void {
    this.report.adapted.push({ path, what });
  }

  unsupported(path: string, what: string): void {
    this.report.unsupported.push({ path, what });
  }

  info(code: string, message: string, path?: string, detail?: Record<string, unknown>): void {
    this.finding("info", code, message, path, detail);
  }

  warn(code: string, message: string, path?: string, detail?: Record<string, unknown>): void {
    this.finding("warning", code, message, path, detail);
  }

  finding(
    severity: ImportFinding["severity"],
    code: string,
    message: string,
    path?: string,
    detail?: Record<string, unknown>,
  ): void {
    const entry: ImportFinding = { code, severity, message };
    if (path !== undefined) entry.path = path;
    if (detail !== undefined) entry.detail = detail;
    this.report.findings.push(entry);
  }

  finalize(): ImportReport {
    const blockers = this.report.findings.filter((finding) => finding.severity !== "info");
    this.report.requiresReview = blockers.length > 0 || this.report.unsupported.length > 0;
    return this.report;
  }
}

export type { AdaptedEntry, ImportFormat, MappedEntry, UnsupportedEntry };
