import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Names never worth importing from an external plugin/skill tree. */
const DEFAULT_IGNORED_NAMES = new Set([".git", ".DS_Store", "__MACOSX", "node_modules", "Thumbs.db"]);

export interface WalkSkip {
  path: string;
  reason: "symlink" | "unsupported-entry";
}

export interface WalkResult {
  /** POSIX relative paths of regular files. */
  files: string[];
  skipped: WalkSkip[];
}

export interface WalkOptions {
  /** Extra relative directories (POSIX) to skip, e.g. `registry` or `commands`. */
  skip?: (relativePath: string, isDirectory: boolean) => boolean;
  ignoredNames?: ReadonlySet<string>;
  maxFiles?: number;
}

export function toPosixPath(value: string): string {
  return value.replace(/\\/g, "/");
}

/**
 * Validate a path relative to a bundle root. Rejects absolute paths, drive
 * prefixes, NULs, empty segments and `..`; returns the cleaned POSIX path.
 */
export function normalizeBundlePath(raw: string): string {
  if (typeof raw !== "string") throw new Error("bundle path must be a string");
  const value = raw.trim().replace(/\\/g, "/").replace(/\/{2,}/g, "/").replace(/^\.\//, "");
  if (!value || value.startsWith("/") || /^[A-Za-z]:/.test(value)) {
    throw new Error(`invalid bundle path: ${JSON.stringify(raw)}`);
  }
  if (value.includes("\0")) throw new Error(`invalid bundle path (NUL): ${JSON.stringify(raw)}`);
  const segments = value.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new Error(`unsafe bundle path: ${JSON.stringify(raw)}`);
  }
  return segments.join("/");
}

export function walkFiles(root: string, options: WalkOptions = {}): WalkResult {
  const files: string[] = [];
  const skipped: WalkSkip[] = [];
  const ignored = options.ignoredNames ?? DEFAULT_IGNORED_NAMES;
  const maxFiles = options.maxFiles ?? 20000;

  const visit = (relativeDir: string): void => {
    const absoluteDir = relativeDir ? join(root, relativeDir) : root;
    let entries;
    try {
      entries = readdirSync(absoluteDir, { withFileTypes: true });
    } catch (error) {
      throw new Error(`cannot read directory ${absoluteDir}: ${error instanceof Error ? error.message : String(error)}`);
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (ignored.has(entry.name)) continue;
      const relative = relativeDir ? `${toPosixPath(relativeDir)}/${entry.name}` : entry.name;
      const absolute = join(root, relative);
      let stats;
      try {
        stats = lstatSync(absolute);
      } catch {
        skipped.push({ path: relative, reason: "unsupported-entry" });
        continue;
      }
      if (stats.isSymbolicLink()) {
        skipped.push({ path: relative, reason: "symlink" });
        continue;
      }
      if (stats.isDirectory()) {
        if (options.skip?.(relative, true)) continue;
        visit(relative);
        continue;
      }
      if (!stats.isFile()) {
        skipped.push({ path: relative, reason: "unsupported-entry" });
        continue;
      }
      if (options.skip?.(relative, false)) continue;
      files.push(relative);
      if (files.length > maxFiles) throw new Error(`import exceeds ${maxFiles} files`);
    }
  };

  visit("");
  files.sort();
  return { files, skipped };
}

export function readText(root: string, relativePath: string): string {
  const safe = normalizeBundlePath(relativePath);
  return readFileSync(join(root, safe), "utf8").replace(/^\uFEFF/, "");
}

export function fileExistsInTree(files: readonly string[], relativePath: string): boolean {
  return files.includes(normalizeBundlePath(relativePath));
}
