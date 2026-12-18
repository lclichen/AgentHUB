import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Opaque `.apkg` artifact store: `<dataDir>/apkg-artifacts/<sha256>.apkg`.
 * AgentHUB only ever stores the encrypted envelope — plaintext bundle bytes
 * from a pack-on-publish request are staged temporarily and deleted.
 */
export class ApkgArtifactStore {
  readonly root: string;

  constructor(dataDir: string) {
    this.root = join(dataDir, "apkg-artifacts");
    mkdirSync(this.root, { recursive: true });
  }

  pathFor(digest: string): string {
    if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error(`invalid apkg digest: ${digest}`);
    return join(this.root, `${digest}.apkg`);
  }

  put(bytes: Buffer): { digest: string; path: string; created: boolean } {
    const digest = createHash("sha256").update(bytes).digest("hex");
    const target = this.pathFor(digest);
    if (existsSync(target)) return { digest, path: target, created: false };
    const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(temporary, bytes);
    try {
      renameSync(temporary, target);
    } catch (error) {
      if (!existsSync(target)) throw error;
      rmSync(temporary, { force: true });
    }
    return { digest, path: target, created: true };
  }

  has(digest: string): boolean {
    return existsSync(this.pathFor(digest));
  }

  get(digest: string): Buffer {
    const target = this.pathFor(digest);
    if (!existsSync(target) || !statSync(target).isFile()) throw new Error(`apkg artifact not found: ${digest}`);
    return readFileSync(target);
  }
}
