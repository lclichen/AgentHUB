import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import JSZip from "jszip";
import { importDirectory, type ImportDirectoryOptions } from "./index.ts";
import { normalizeBundlePath } from "./paths.ts";
import { ImportError, type ImportResult } from "./types.ts";

export interface ZipImportOptions extends ImportDirectoryOptions {
  filename?: string;
  maxEntries?: number;
  maxTotalBytes?: number;
  maxFileBytes?: number;
}

const DEFAULT_MAX_ENTRIES = 20_000;
const DEFAULT_MAX_TOTAL_BYTES = 200 * 1024 * 1024;
const DEFAULT_MAX_FILE_BYTES = 100 * 1024 * 1024;

function isZipNoise(path: string): boolean {
  const parts = path.split("/");
  return parts.includes("__MACOSX") || parts.some((part) => part === ".DS_Store" || part === "Thumbs.db");
}

function stripWrapper(paths: string[]): { paths: string[]; wrapper?: string } {
  if (paths.length === 0) return { paths };
  const firstSegments = new Set(paths.map((path) => path.split("/")[0]));
  if (firstSegments.size !== 1) return { paths };
  const wrapper = [...firstSegments][0];
  // A canonical bundle often has every file under `.pi/`; that is content,
  // not a wrapper folder.
  if (wrapper === ".pi" || wrapper === "labs" || wrapper === ".apkg_runtime") return { paths };
  if (!paths.every((path) => path.startsWith(`${wrapper}/`))) return { paths };
  const stripped = paths.map((path) => path.slice(wrapper.length + 1)).filter((path) => path.length > 0);
  if (stripped.length !== paths.length) return { paths };
  return { paths: stripped, wrapper };
}

/**
 * Detect Unix symlink entries by scanning the ZIP central directory (JSZip
 * does not preserve the external Unix mode on read). Best-effort: a malformed
 * directory scan returns [] and extraction still enforces path/size limits.
 */
export function findZipSymlinkEntries(buffer: Uint8Array): string[] {
  const view = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const found: string[] = [];
  const minEocd = 22;
  if (view.length < minEocd) return found;
  let eocd = -1;
  const searchStart = Math.max(0, view.length - 22 - 0xffff);
  for (let offset = view.length - minEocd; offset >= searchStart; offset -= 1) {
    if (view.readUInt32LE(offset) === 0x06054b50) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) return found;
  const entryCount = view.readUInt16LE(eocd + 10);
  const centralOffset = view.readUInt32LE(eocd + 16);
  if (centralOffset === 0xffffffff) return found; // ZIP64: let extraction limits guard it.
  let cursor = centralOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > view.length || view.readUInt32LE(cursor) !== 0x02014b50) break;
    const versionMadeBy = view.readUInt16LE(cursor + 4);
    const os = versionMadeBy >> 8;
    const nameLength = view.readUInt16LE(cursor + 28);
    const extraLength = view.readUInt16LE(cursor + 30);
    const commentLength = view.readUInt16LE(cursor + 32);
    const externalAttrs = view.readUInt32LE(cursor + 38);
    const nameStart = cursor + 46;
    if (nameStart + nameLength > view.length) break;
    const name = view.subarray(nameStart, nameStart + nameLength).toString("utf8");
    if (os === 3 && ((externalAttrs >>> 16) & 0o170000) === 0o120000) {
      found.push(name);
    }
    cursor = nameStart + nameLength + extraLength + commentLength;
  }
  return found;
}

/**
 * Extract an in-memory zip into a private temp directory and run normal
 * format detection/import on it, then remove the temp directory. No archive
 * entry is ever executed; every path is validated and size/count bounded.
 */
export async function importZipBuffer(buffer: Uint8Array, options: ZipImportOptions = {}): Promise<ImportResult> {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const symlinks = findZipSymlinkEntries(buffer);
  if (symlinks.length > 0) {
    throw new ImportError(`Zip contains symlink entries, refusing to extract: ${symlinks.slice(0, 5).join(", ")}`);
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer, { checkCRC32: false });
  } catch (error) {
    throw new ImportError(`Invalid zip archive: ${error instanceof Error ? error.message : String(error)}`);
  }
  const entries = Object.values(zip.files).filter((entry) => !entry.dir);
  if (entries.length > maxEntries) throw new ImportError(`Zip contains ${entries.length} entries, limit is ${maxEntries}`);

  const extracted = new Map<string, Buffer>();
  let totalBytes = 0;
  for (const entry of entries) {
    // JSZip sanitizes traversal in entry.name; validate the original archive
    // name before trusting the sanitized one.
    const rawName = (entry as { unsafeOriginalName?: string }).unsafeOriginalName ?? entry.name;
    if (rawName.endsWith("/")) continue;
    let safe: string;
    try {
      safe = normalizeBundlePath(rawName);
    } catch (error) {
      throw new ImportError(`Unsafe zip entry "${rawName}": ${error instanceof Error ? error.message : String(error)}`);
    }
    if (isZipNoise(safe)) continue;
    if (extracted.has(safe)) throw new ImportError(`Duplicate zip entry: ${safe}`);
    let data: Buffer;
    try {
      data = await entry.async("nodebuffer");
    } catch (error) {
      throw new ImportError(`Failed to extract zip entry "${safe}": ${error instanceof Error ? error.message : String(error)}`);
    }
    if (data.length > maxFileBytes) throw new ImportError(`Zip entry "${safe}" exceeds ${maxFileBytes} bytes`);
    totalBytes += data.length;
    if (totalBytes > maxTotalBytes) throw new ImportError(`Zip expanded size exceeds ${maxTotalBytes} bytes`);
    extracted.set(safe, data);
  }
  if (extracted.size === 0) throw new ImportError("Zip archive contains no files");

  const wrapped = stripWrapper([...extracted.keys()]);
  const files = new Map<string, Buffer>();
  for (const [path, data] of extracted) {
    const target = wrapped.wrapper ? path.slice(wrapped.wrapper.length + 1) : path;
    files.set(target, data);
  }

  const tempRoot = mkdtempSync(join(tmpdir(), "agenthub-zip-"));
  try {
    for (const [path, data] of files) {
      const target = join(tempRoot, ...path.split("/"));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, data);
    }
    const result = await importDirectory(tempRoot, options);
    const digest = createHash("sha256").update(buffer).digest("hex");
    result.report.source = {
      path: options.filename ?? "<zip>",
      digest: `sha256:${digest}`,
    };
    if (wrapped.wrapper) {
      result.report.findings.push({
        code: "zip-wrapper-removed",
        severity: "info",
        message: `Removed wrapper directory "${wrapped.wrapper}" while extracting the zip`,
        detail: { wrapper: wrapped.wrapper },
      });
    }
    return result;
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}
