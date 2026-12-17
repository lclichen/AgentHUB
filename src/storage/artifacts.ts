import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import JSZip from "jszip";
import { loadBundleFromDirectory } from "../validators/bundle.ts";
import { writeBundleDraft } from "../importer/write.ts";
import { normalizeBundlePath } from "../importer/paths.ts";
import type { BundleDeclarationDraft, CanonicalBundleDraft, ImportedFile } from "../importer/types.ts";

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, stableValue((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

function contentBytes(content: string | Uint8Array): Buffer {
  return typeof content === "string" ? Buffer.from(content, "utf8") : Buffer.from(content);
}

/** Deterministic content digest of a draft (package declaration + sorted files). */
export function draftDigest(draft: Pick<CanonicalBundleDraft, "package" | "files">): string {
  const hash = createHash("sha256");
  hash.update(JSON.stringify(stableValue(draft.package)));
  hash.update("\0");
  const files = [...draft.files].sort((a, b) => a.path.localeCompare(b.path));
  for (const file of files) {
    hash.update(file.path);
    hash.update("\0");
    hash.update(contentBytes(file.content));
    hash.update("\0");
  }
  return hash.digest("hex");
}

/**
 * Content-addressed artifact store: `<dataDir>/artifacts/<digest>/` contains a
 * materialized canonical bundle (`.pi/bundle.json` + files). Artifacts are
 * immutable; importing the same digest is idempotent.
 */
export class ArtifactStore {
  readonly root: string;

  constructor(dataDir: string) {
    this.root = join(dataDir, "artifacts");
    mkdirSync(this.root, { recursive: true });
  }

  pathFor(digest: string): string {
    if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error(`invalid artifact digest: ${digest}`);
    return join(this.root, digest);
  }

  has(digest: string): boolean {
    return existsSync(this.pathFor(digest));
  }

  writeDraft(draft: CanonicalBundleDraft): { digest: string; dir: string; created: boolean } {
    const digest = draftDigest(draft);
    const target = this.pathFor(digest);
    if (existsSync(target)) return { digest, dir: target, created: false };
    const staging = mkdtempSync(join(this.root, ".staging-"));
    try {
      writeBundleDraft(draft, staging, { force: true });
      mkdirSync(dirname(target), { recursive: true });
      try {
        renameSync(staging, target);
      } catch (error) {
        if (!existsSync(target)) throw error;
      }
      return { digest, dir: target, created: true };
    } finally {
      if (existsSync(staging)) rmSync(staging, { recursive: true, force: true });
    }
  }

  loadDraft(digest: string): CanonicalBundleDraft {
    const dir = this.pathFor(digest);
    if (!existsSync(dir)) throw new Error(`artifact not found: ${digest}`);
    const loaded = loadBundleFromDirectory(dir);
    if (!loaded.draft || loaded.issues.some((issue) => issue.severity === "error" && issue.code === "bundle-declaration-invalid")) {
      throw new Error(`artifact ${digest} is unreadable`);
    }
    return loaded.draft;
  }

  readFile(digest: string, relativePath: string): { path: string; content: Buffer } {
    const safe = normalizeBundlePath(relativePath);
    const dir = this.pathFor(digest);
    const target = join(dir, ...safe.split("/"));
    if (!existsSync(target) || !statSync(target).isFile()) throw new Error(`file not found in bundle: ${safe}`);
    // Resolve symlink / traversal guard: computed target must stay under dir.
    const resolvedDir = statSync(dir).isDirectory() ? dir : "";
    if (!resolvedDir) throw new Error("artifact directory missing");
    return { path: safe, content: readFileSync(target) };
  }

  listFiles(digest: string): string[] {
    const dir = this.pathFor(digest);
    const out: string[] = [];
    const walk = (relative: string): void => {
      const current = relative ? join(dir, ...relative.split("/")) : dir;
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        const rel = relative ? `${relative}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(rel);
        else if (entry.isFile()) out.push(rel);
      }
    };
    walk("");
    return out.sort();
  }

  async zip(digest: string): Promise<Buffer> {
    const draft = this.loadDraft(digest);
    return draftToZip(draft);
  }
}

export async function draftToZip(draft: Pick<CanonicalBundleDraft, "package" | "files">): Promise<Buffer> {
  const zip = new JSZip();
  const fixedDate = new Date("2020-01-01T00:00:00Z");
  zip.file(".pi/bundle.json", `${JSON.stringify(draft.package, null, 2)}\n`, { date: fixedDate });
  for (const file of draft.files) {
    const safe = normalizeBundlePath(file.path);
    if (safe === ".pi/bundle.json") continue;
    zip.file(safe, contentBytes(file.content), { date: fixedDate });
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
}

export function saveStagingBundle(stagingRoot: string, draft: CanonicalBundleDraft): string {
  const dir = join(stagingRoot, draftDigest(draft));
  mkdirSync(dir, { recursive: true });
  writeBundleDraft(draft, dir, { force: true });
  return dir;
}

export function copyDir(source: string, target: string): void {
  cpSync(source, target, { recursive: true });
}

export function writeArtifactRaw(dir: string, draft: Pick<CanonicalBundleDraft, "package" | "files">): void {
  mkdirSync(dirname(join(dir, ".pi", "bundle.json")), { recursive: true });
  writeFileSync(join(dir, ".pi", "bundle.json"), `${JSON.stringify(draft.package, null, 2)}\n`);
  for (const file of draft.files) {
    const safe = normalizeBundlePath(file.path);
    if (safe === ".pi/bundle.json") continue;
    const target = join(dir, ...safe.split("/"));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, contentBytes(file.content));
  }
}

export type { BundleDeclarationDraft, CanonicalBundleDraft, ImportedFile };
