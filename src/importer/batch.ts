import type { ImportResult } from "./types.ts";

export interface MarketplaceEntryResult {
  /** Entry name as declared in marketplace.json (or plugin name when missing). */
  name: string;
  sourceKind: "local" | "external" | "invalid";
  sourceRef: string;
  status: "imported" | "skipped" | "failed";
  result?: ImportResult;
  error?: string;
}

export interface MarketplaceImportResult {
  schemaVersion: 1;
  format: "claude-marketplace";
  generatedAt: string;
  marketplace: {
    name: string;
    owner?: string;
    pluginCount: number;
  };
  entries: MarketplaceEntryResult[];
  warnings: string[];
}
