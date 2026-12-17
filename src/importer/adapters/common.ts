import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { normalizeBundlePath, toPosixPath } from "../paths.ts";
import type { CanonicalBundleDraft, ImportedFile } from "../types.ts";
import type { Reporter } from "../report.ts";

export function isFile(root: string, relativePath: string): boolean {
  try {
    const safe = normalizeBundlePath(relativePath);
    return statSync(join(root, safe)).isFile();
  } catch {
    return false;
  }
}

export function isDirectory(root: string, relativePath: string): boolean {
  try {
    const safe = normalizeBundlePath(relativePath);
    return statSync(join(root, safe)).isDirectory();
  } catch {
    return false;
  }
}

export function fileExists(root: string, relativePath: string): boolean {
  try {
    return existsSync(join(root, normalizeBundlePath(relativePath)));
  } catch {
    return false;
  }
}

/**
 * Copy every regular file below `fromPrefix` (relative to root) to `toPrefix`
 * preserving the sub-path. Returns the number of files copied.
 */
export function copyTree(options: {
  root: string;
  files: readonly string[];
  fromPrefix: string;
  toPrefix: string;
  kind: string;
  draft: CanonicalBundleDraft;
  reporter: Reporter;
}): number {
  const fromPrefix = toPosixPath(options.fromPrefix).replace(/\/+$/, "");
  const toPrefix = toPosixPath(options.toPrefix).replace(/\/+$/, "");
  const selected = options.files.filter((file) => file === fromPrefix || file.startsWith(`${fromPrefix}/`));
  for (const file of selected) {
    const relative = file === fromPrefix ? "" : file.slice(fromPrefix.length + 1);
    if (!relative) continue;
    const target = normalizeBundlePath(`${toPrefix}/${relative}`);
    addFile(options.draft, target, readFileSync(join(options.root, file)));
    options.reporter.mapped(file, target, options.kind);
  }
  return selected.length;
}

export function addFile(
  draft: CanonicalBundleDraft,
  path: string,
  content: string | Uint8Array,
): ImportedFile {
  const safe = normalizeBundlePath(path);
  const existing = draft.files.find((file) => file.path === safe);
  if (existing) {
    existing.content = content;
    return existing;
  }
  const file = { path: safe, content };
  draft.files.push(file);
  return file;
}

export function jsonText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}
