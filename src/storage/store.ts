import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

export type PackageRow = { name: string; title: string; description: string | null; createdAt: string; updatedAt: string };
export type VersionStatus = "draft" | "published" | "deprecated";
export type PackageType = "plain" | "apkg";
export type VersionRow = {
  id: string;
  packageName: string;
  version: string;
  channel: string | null;
  title: string;
  description: string | null;
  manifest: Record<string, unknown>;
  source: Record<string, unknown> | null;
  digest: string;
  artifactRef: string;
  status: VersionStatus;
  report: Record<string, unknown> | null;
  createdAt: string;
  publishedAt: string | null;
  packageType: PackageType;
  /** Non-secret metadata derived from an .apkg envelope (header/license/options/fingerprint). */
  apkgMeta: Record<string, unknown> | null;
};
export type ImportStatus = "previewed" | "applied" | "discarded";
export type ImportRow = {
  id: string;
  format: string;
  filename: string | null;
  sourcePath: string | null;
  sourceDigest: string | null;
  digest: string | null;
  packageName: string | null;
  packageVersion: string | null;
  report: Record<string, unknown>;
  stagedRef: string | null;
  status: ImportStatus;
  createdAt: string;
  appliedAt: string | null;
  actor: string | null;
  ownerId?: number | null;
  ownerUsername?: string | null;
  packageType?: PackageType;
  apkgOptions?: Record<string, unknown> | null;
};
export type ConnectionRow = {
  id: string;
  name: string;
  kind: string;
  baseUrl: string;
  secretRef: string | null;
  defaultProjectId: string | null;
  defaultMode: string | null;
  purposes: string[];
  limits: Record<string, unknown>;
  enabled: boolean;
  lastHealth: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
};
export type RunStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled" | "needs-human";
export type RunRow = {
  id: string;
  connectionId: string;
  purpose: string;
  status: RunStatus;
  input: Record<string, unknown>;
  summary: Record<string, unknown> | null;
  error: string | null;
  sessionId: string | null;
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
  actor: string | null;
};
export type RunEventRow = { runId: string; seq: number; at: string; type: string; payload: Record<string, unknown> };
export type TestSuiteRow = {
  id: string;
  name: string;
  packageName: string | null;
  packageVersion: string | null;
  spec: Record<string, unknown>;
  createdAt: string;
};
export type TestResultRow = {
  id: string;
  runId: string | null;
  suiteId: string | null;
  caseId: string;
  verdict: string;
  details: Record<string, unknown>;
  createdAt: string;
};
export type FixProposalRow = {
  id: string;
  packageName: string;
  packageVersion: string;
  connectionId: string | null;
  baseDigest: string;
  edits: Array<{ path: string; content: string }>;
  summary: string | null;
  baseReport: Record<string, unknown> | null;
  proposedReport: Record<string, unknown> | null;
  status: string;
  createdAt: string;
  appliedVersion: string | null;
};
export type AuditRow = {
  id: string;
  at: string;
  actor: string;
  action: string;
  targetType: string | null;
  targetId: string | null;
  outcome: string;
  detail: Record<string, unknown> | null;
};
export type ReviewStatus = "approved" | "rejected" | "revoked";
export type ReviewRow = {
  id: string;
  packageName: string;
  version: string;
  digest: string;
  status: ReviewStatus;
  reviewer: string;
  note: string | null;
  createdAt: string;
  updatedAt: string;
};
export type PackageMetaRow = {
  packageName: string;
  ownerId: number;
  ownerUsername: string;
  packageType: PackageType;
  category: string;
  icon: string | null;
  downloads: number;
  installs: number;
  likes: number;
  featured: boolean;
  titleOverride: string | null;
  descriptionOverride: string | null;
  tagsOverride: string[] | null;
  createdAt: string;
  updatedAt: string;
};
export type SessionRow = {
  sidHash: string;
  userId: number;
  username: string;
  role: string;
  email: string | null;
  providerId: string | null;
  externalUserId: string | null;
  providerRole: string | null;
  createdAt: string;
  expiresAt: string;
};
export type ExternalIdentityRow = {
  providerId: string;
  externalUserId: string;
  accountId: number;
  username: string;
  email: string | null;
  providerRole: string;
  createdAt: string;
  updatedAt: string;
};
export type AccountRow = {
  id: number;
  username: string;
  email: string | null;
  createdAt: string;
  updatedAt: string;
};
export type AccessTokenRow = {
  id: string;
  accountId: number;
  name: string;
  prefix: string;
  role: string;
  providerId: string | null;
  externalUserId: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
};

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string" || !value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

export class HubStore {
  readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ":memory:") this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = OFF;");
    this.migrate();
  }

  close(): void {
    this.db.close();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS packages (
        name TEXT PRIMARY KEY COLLATE NOCASE,
        title TEXT NOT NULL,
        description TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS package_versions (
        id TEXT PRIMARY KEY,
        package_name TEXT NOT NULL COLLATE NOCASE,
        version TEXT NOT NULL,
        channel TEXT,
        title TEXT NOT NULL,
        description TEXT,
        manifest_json TEXT NOT NULL,
        source_json TEXT,
        digest TEXT NOT NULL,
        artifact_ref TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft',
        report_json TEXT,
        created_at TEXT NOT NULL,
        published_at TEXT,
        package_type TEXT NOT NULL DEFAULT 'plain',
        apkg_meta_json TEXT,
        UNIQUE(package_name, version)
      );
      CREATE TABLE IF NOT EXISTS imports (
        id TEXT PRIMARY KEY,
        format TEXT NOT NULL,
        filename TEXT,
        source_path TEXT,
        source_digest TEXT,
        digest TEXT,
        package_name TEXT,
        package_version TEXT,
        report_json TEXT NOT NULL,
        staged_ref TEXT,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        applied_at TEXT,
        actor TEXT,
        owner_id INTEGER,
        owner_username TEXT,
        package_type TEXT NOT NULL DEFAULT 'plain',
        apkg_options_json TEXT
      );
      CREATE TABLE IF NOT EXISTS connections (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        base_url TEXT NOT NULL,
        secret_ref TEXT,
        default_project_id TEXT,
        default_mode TEXT,
        purposes_json TEXT NOT NULL,
        limits_json TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        last_health_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS secrets (
        ref TEXT PRIMARY KEY,
        ciphertext TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        connection_id TEXT NOT NULL,
        purpose TEXT NOT NULL,
        status TEXT NOT NULL,
        input_json TEXT NOT NULL,
        summary_json TEXT,
        error TEXT,
        session_id TEXT,
        created_at TEXT NOT NULL,
        started_at TEXT,
        ended_at TEXT,
        actor TEXT
      );
      CREATE TABLE IF NOT EXISTS run_events (
        run_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        at TEXT NOT NULL,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        PRIMARY KEY (run_id, seq)
      );
      CREATE TABLE IF NOT EXISTS test_suites (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        package_name TEXT,
        package_version TEXT,
        spec_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS test_results (
        id TEXT PRIMARY KEY,
        run_id TEXT,
        suite_id TEXT,
        case_id TEXT NOT NULL,
        verdict TEXT NOT NULL,
        details_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS fix_proposals (
        id TEXT PRIMARY KEY,
        package_name TEXT NOT NULL COLLATE NOCASE,
        package_version TEXT NOT NULL,
        connection_id TEXT,
        base_digest TEXT NOT NULL,
        edits_json TEXT NOT NULL,
        summary TEXT,
        base_report_json TEXT,
        proposed_report_json TEXT,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        applied_version TEXT
      );
      CREATE TABLE IF NOT EXISTS audit_events (
        id TEXT PRIMARY KEY,
        at TEXT NOT NULL,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        target_type TEXT,
        target_id TEXT,
        outcome TEXT NOT NULL,
        detail_json TEXT
      );
      CREATE TABLE IF NOT EXISTS package_meta (
        package_name TEXT PRIMARY KEY COLLATE NOCASE,
        owner_id INTEGER NOT NULL DEFAULT 0,
        owner_username TEXT NOT NULL DEFAULT 'AgentHUB 官方',
        package_type TEXT NOT NULL DEFAULT 'plain',
        category TEXT NOT NULL DEFAULT 'productivity',
        icon TEXT,
        downloads INTEGER NOT NULL DEFAULT 0,
        installs INTEGER NOT NULL DEFAULT 0,
        likes INTEGER NOT NULL DEFAULT 0,
        featured INTEGER NOT NULL DEFAULT 0,
        title_override TEXT,
        description_override TEXT,
        tags_override_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS package_likes (
        package_name TEXT NOT NULL COLLATE NOCASE,
        user_id INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (package_name, user_id)
      );
      CREATE TABLE IF NOT EXISTS package_reviews (
        id TEXT PRIMARY KEY,
        package_name TEXT NOT NULL COLLATE NOCASE,
        version TEXT NOT NULL,
        digest TEXT NOT NULL,
        status TEXT NOT NULL,
        reviewer TEXT NOT NULL,
        note TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(package_name, version)
      );
      CREATE TABLE IF NOT EXISTS sessions (
        sid_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        username TEXT NOT NULL,
        role TEXT NOT NULL,
        email TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        provider_id TEXT,
        external_user_id TEXT,
        provider_role TEXT
      );
      CREATE TABLE IF NOT EXISTS accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL DEFAULT '',
        email TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS external_identities (
        provider_id TEXT NOT NULL,
        external_user_id TEXT NOT NULL,
        account_id INTEGER NOT NULL,
        username TEXT NOT NULL,
        email TEXT,
        provider_role TEXT NOT NULL DEFAULT 'user',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (provider_id, external_user_id)
      );
      CREATE INDEX IF NOT EXISTS idx_external_identities_account ON external_identities(account_id);
      CREATE TABLE IF NOT EXISTS access_tokens (
        id TEXT PRIMARY KEY,
        account_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        prefix TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user',
        provider_id TEXT,
        external_user_id TEXT,
        created_at TEXT NOT NULL,
        last_used_at TEXT,
        expires_at TEXT
      );
    `);
    this.ensureColumn("imports", "owner_id", "INTEGER");
    this.ensureColumn("imports", "owner_username", "TEXT");
    this.ensureColumn("imports", "package_type", "TEXT NOT NULL DEFAULT 'plain'");
    this.ensureColumn("imports", "apkg_options_json", "TEXT");
    this.ensureColumn("package_versions", "package_type", "TEXT NOT NULL DEFAULT 'plain'");
    this.ensureColumn("package_versions", "apkg_meta_json", "TEXT");
    this.ensureColumn("package_meta", "package_type", "TEXT NOT NULL DEFAULT 'plain'");
    this.ensureColumn("sessions", "provider_id", "TEXT");
    this.ensureColumn("sessions", "external_user_id", "TEXT");
    this.ensureColumn("sessions", "provider_role", "TEXT");
    this.migrateLegacyAccounts();
  }

  /**
   * Existing single-platform deployments stored raw platform user ids in
   * package_meta.owner_id / package_likes.user_id / sessions.user_id. Preserve
   * them as canonical accounts whose legacy identity is (provider "default",
   * external_user_id = old numeric id). Idempotent.
   */
  private migrateLegacyAccounts(): void {
    const wanted = new Map<number, { username: string; email: string | null; role: string }>();
    const learn = (id: unknown, username: unknown, email: unknown, role: unknown): void => {
      const numeric = typeof id === "number" ? id : Number(id);
      if (!Number.isInteger(numeric) || numeric <= 0) return;
      const current = wanted.get(numeric);
      const name = typeof username === "string" && username.trim() ? username.trim() : current?.username || `user-${numeric}`;
      wanted.set(numeric, {
        username: name,
        email: typeof email === "string" ? email : current?.email ?? null,
        role: role === "admin" ? "admin" : current?.role === "admin" ? "admin" : "user",
      });
    };
    for (const row of this.db.prepare("SELECT owner_id, owner_username FROM package_meta WHERE owner_id > 0").all() as Array<Record<string, unknown>>) {
      learn(row.owner_id, row.owner_username, null, "user");
    }
    for (const row of this.db.prepare("SELECT DISTINCT user_id FROM package_likes WHERE user_id > 0").all() as Array<Record<string, unknown>>) {
      learn(row.user_id, null, null, "user");
    }
    for (const row of this.db.prepare("SELECT DISTINCT owner_id, owner_username FROM imports WHERE owner_id > 0").all() as Array<Record<string, unknown>>) {
      learn(row.owner_id, row.owner_username, null, "user");
    }
    for (const row of this.db.prepare("SELECT DISTINCT user_id, username, email, role FROM sessions WHERE user_id > 0").all() as Array<Record<string, unknown>>) {
      learn(row.user_id, row.username, row.email, row.role);
    }
    const now = nowIso();
    for (const [accountId, info] of wanted) {
      const existingAccount = this.getAccount(accountId);
      if (!existingAccount) {
        this.db
          .prepare("INSERT INTO accounts(id, username, email, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
          .run(accountId, info.username, info.email, now, now);
      }
      const existingIdentity = this.getExternalIdentity("default", String(accountId));
      if (!existingIdentity) {
        this.db
          .prepare(
            `INSERT OR IGNORE INTO external_identities(provider_id, external_user_id, account_id, username, email, provider_role, created_at, updated_at)
             VALUES ('default', ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(String(accountId), accountId, info.username, info.email, info.role, now, now);
      }
    }
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const rows = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: unknown }>;
    if (rows.some((row) => row.name === column)) return;
    this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }

  // ------------------------------------------------------------- packages

  upsertPackage(name: string, title: string, description: string | null): void {
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO packages(name, title, description, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET title = excluded.title, description = excluded.description, updated_at = excluded.updated_at`,
      )
      .run(name, title, description, now, now);
  }

  saveVersion(
    row: Omit<VersionRow, "id" | "packageType" | "apkgMeta"> & {
      id?: string;
      packageType?: PackageType;
      apkgMeta?: Record<string, unknown> | null;
    },
  ): VersionRow {
    const id = row.id ?? randomUUID();
    const existing = this.getVersion(row.packageName, row.version);
    const finalId = existing?.id ?? id;
    const packageType: PackageType = row.packageType === "apkg" ? "apkg" : "plain";
    const apkgMeta = row.apkgMeta ?? null;
    this.db
      .prepare(
        `INSERT INTO package_versions(id, package_name, version, channel, title, description, manifest_json, source_json, digest, artifact_ref, status, report_json, created_at, published_at, package_type, apkg_meta_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(package_name, version) DO UPDATE SET
           channel = excluded.channel, title = excluded.title, description = excluded.description,
           manifest_json = excluded.manifest_json, source_json = excluded.source_json,
           digest = excluded.digest, artifact_ref = excluded.artifact_ref, status = excluded.status,
           report_json = excluded.report_json, published_at = excluded.published_at,
           package_type = excluded.package_type, apkg_meta_json = excluded.apkg_meta_json`,
      )
      .run(
        finalId,
        row.packageName,
        row.version,
        row.channel ?? null,
        row.title,
        row.description ?? null,
        JSON.stringify(row.manifest),
        row.source ? JSON.stringify(row.source) : null,
        row.digest,
        row.artifactRef,
        row.status,
        row.report ? JSON.stringify(row.report) : null,
        row.createdAt,
        row.publishedAt ?? null,
        packageType,
        apkgMeta ? JSON.stringify(apkgMeta) : null,
      );
    this.invalidateStaleReview(row.packageName, row.version, row.digest);
    return this.getVersion(row.packageName, row.version)!;
  }

  /** A version whose artifact digest changed can no longer carry an approval for the old bytes. */
  private invalidateStaleReview(packageName: string, version: string, digest: string): void {
    const review = this.getReview(packageName, version);
    if (!review || review.digest === digest || review.status === "revoked") return;
    this.db
      .prepare("UPDATE package_reviews SET status = 'revoked', note = ?, updated_at = ? WHERE package_name = ? AND version = ?")
      .run("版本内容已变更，原审核自动失效", nowIso(), packageName, version);
  }

  private versionFromRow(raw: Record<string, unknown>): VersionRow {
    return {
      id: String(raw.id),
      packageName: String(raw.package_name),
      version: String(raw.version),
      channel: typeof raw.channel === "string" ? raw.channel : null,
      title: String(raw.title),
      description: typeof raw.description === "string" ? raw.description : null,
      manifest: parseJson<Record<string, unknown>>(raw.manifest_json, {}),
      source: raw.source_json ? parseJson<Record<string, unknown> | null>(raw.source_json, null) : null,
      digest: String(raw.digest),
      artifactRef: String(raw.artifact_ref),
      status: String(raw.status) as VersionStatus,
      report: raw.report_json ? parseJson<Record<string, unknown> | null>(raw.report_json, null) : null,
      createdAt: String(raw.created_at),
      publishedAt: typeof raw.published_at === "string" ? raw.published_at : null,
      packageType: raw.package_type === "apkg" ? "apkg" : "plain",
      apkgMeta: raw.apkg_meta_json ? parseJson<Record<string, unknown> | null>(raw.apkg_meta_json, null) : null,
    };
  }

  getVersion(packageName: string, version: string): VersionRow | null {
    const row = this.db
      .prepare("SELECT * FROM package_versions WHERE package_name = ? AND version = ?")
      .get(packageName, version) as Record<string, unknown> | undefined;
    return row ? this.versionFromRow(row) : null;
  }

  getVersionById(id: string): VersionRow | null {
    const row = this.db.prepare("SELECT * FROM package_versions WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? this.versionFromRow(row) : null;
  }

  listVersions(packageName: string): VersionRow[] {
    const rows = this.db
      .prepare("SELECT * FROM package_versions WHERE package_name = ? ORDER BY created_at ASC")
      .all(packageName) as Record<string, unknown>[];
    return rows.map((row) => this.versionFromRow(row));
  }

  listAllVersions(): VersionRow[] {
    const rows = this.db.prepare("SELECT * FROM package_versions ORDER BY created_at ASC").all() as Record<string, unknown>[];
    return rows.map((row) => this.versionFromRow(row));
  }

  updateVersionStatus(packageName: string, version: string, status: VersionStatus): VersionRow | null {
    const existing = this.getVersion(packageName, version);
    if (!existing) return null;
    const publishedAt = status === "published" ? existing.publishedAt ?? nowIso() : existing.publishedAt;
    this.db
      .prepare("UPDATE package_versions SET status = ?, published_at = ? WHERE package_name = ? AND version = ?")
      .run(status, publishedAt, packageName, version);
    return this.getVersion(packageName, version);
  }

  deleteVersion(packageName: string, version: string): boolean {
    const result = this.db
      .prepare("DELETE FROM package_versions WHERE package_name = ? AND version = ?")
      .run(packageName, version);
    return Number(result.changes) > 0;
  }

  getPackage(packageName: string): PackageRow | null {
    const row = this.db.prepare("SELECT * FROM packages WHERE name = ?").get(packageName) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      name: String(row.name),
      title: String(row.title),
      description: typeof row.description === "string" ? row.description : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  listPackages(): PackageRow[] {
    const rows = this.db.prepare("SELECT * FROM packages ORDER BY updated_at DESC, name ASC").all() as Record<string, unknown>[];
    return rows.map((row) => ({
      name: String(row.name),
      title: String(row.title),
      description: typeof row.description === "string" ? row.description : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    }));
  }

  // -------------------------------------------------------------- imports

  createImport(input: Omit<ImportRow, "id" | "createdAt" | "appliedAt">): ImportRow {
    const id = randomUUID();
    const createdAt = nowIso();
    this.db
      .prepare(
        `INSERT INTO imports(id, format, filename, source_path, source_digest, digest, package_name, package_version, report_json, staged_ref, status, created_at, applied_at, actor, owner_id, owner_username, package_type, apkg_options_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.format,
        input.filename ?? null,
        input.sourcePath ?? null,
        input.sourceDigest ?? null,
        input.digest ?? null,
        input.packageName ?? null,
        input.packageVersion ?? null,
        JSON.stringify(input.report),
        input.stagedRef ?? null,
        input.status,
        createdAt,
        input.actor ?? null,
        input.ownerId ?? null,
        input.ownerUsername ?? null,
        input.packageType === "apkg" ? "apkg" : "plain",
        input.apkgOptions ? JSON.stringify(input.apkgOptions) : null,
      );
    return this.getImport(id)!;
  }

  private importFromRow(raw: Record<string, unknown>): ImportRow {
    return {
      id: String(raw.id),
      format: String(raw.format),
      filename: typeof raw.filename === "string" ? raw.filename : null,
      sourcePath: typeof raw.source_path === "string" ? raw.source_path : null,
      sourceDigest: typeof raw.source_digest === "string" ? raw.source_digest : null,
      digest: typeof raw.digest === "string" ? raw.digest : null,
      packageName: typeof raw.package_name === "string" ? raw.package_name : null,
      packageVersion: typeof raw.package_version === "string" ? raw.package_version : null,
      report: parseJson<Record<string, unknown>>(raw.report_json, {}),
      stagedRef: typeof raw.staged_ref === "string" ? raw.staged_ref : null,
      status: String(raw.status) as ImportStatus,
      createdAt: String(raw.created_at),
      appliedAt: typeof raw.applied_at === "string" ? raw.applied_at : null,
      actor: typeof raw.actor === "string" ? raw.actor : null,
      ownerId: typeof raw.owner_id === "number" ? raw.owner_id : null,
      ownerUsername: typeof raw.owner_username === "string" ? raw.owner_username : null,
      packageType: raw.package_type === "apkg" ? "apkg" : "plain",
      apkgOptions: raw.apkg_options_json ? parseJson<Record<string, unknown> | null>(raw.apkg_options_json, null) : null,
    };
  }

  getImport(id: string): ImportRow | null {
    const row = this.db.prepare("SELECT * FROM imports WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? this.importFromRow(row) : null;
  }

  listImports(limit = 100): ImportRow[] {
    const rows = this.db.prepare("SELECT * FROM imports ORDER BY created_at DESC LIMIT ?").all(limit) as Record<string, unknown>[];
    return rows.map((row) => this.importFromRow(row));
  }

  updateImport(id: string, patch: Partial<Pick<ImportRow, "status" | "appliedAt" | "digest" | "packageName" | "packageVersion">>): ImportRow | null {
    const existing = this.getImport(id);
    if (!existing) return null;
    const next = { ...existing, ...patch };
    this.db
      .prepare("UPDATE imports SET status = ?, applied_at = ?, digest = ?, package_name = ?, package_version = ? WHERE id = ?")
      .run(next.status, next.appliedAt, next.digest, next.packageName, next.packageVersion, id);
    return this.getImport(id);
  }

  // ---------------------------------------------------------- connections

  createConnection(row: Omit<ConnectionRow, "createdAt" | "updatedAt">): ConnectionRow {
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO connections(id, name, kind, base_url, secret_ref, default_project_id, default_mode, purposes_json, limits_json, enabled, last_health_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.name,
        row.kind,
        row.baseUrl,
        row.secretRef,
        row.defaultProjectId,
        row.defaultMode,
        JSON.stringify(row.purposes),
        JSON.stringify(row.limits),
        row.enabled ? 1 : 0,
        row.lastHealth ? JSON.stringify(row.lastHealth) : null,
        now,
        now,
      );
    return this.getConnection(row.id)!;
  }

  private connectionFromRow(raw: Record<string, unknown>): ConnectionRow {
    return {
      id: String(raw.id),
      name: String(raw.name),
      kind: String(raw.kind),
      baseUrl: String(raw.base_url),
      secretRef: typeof raw.secret_ref === "string" ? raw.secret_ref : null,
      defaultProjectId: typeof raw.default_project_id === "string" ? raw.default_project_id : null,
      defaultMode: typeof raw.default_mode === "string" ? raw.default_mode : null,
      purposes: parseJson<string[]>(raw.purposes_json, []),
      limits: parseJson<Record<string, unknown>>(raw.limits_json, {}),
      enabled: Number(raw.enabled) !== 0,
      lastHealth: raw.last_health_json ? parseJson<Record<string, unknown> | null>(raw.last_health_json, null) : null,
      createdAt: String(raw.created_at),
      updatedAt: String(raw.updated_at),
    };
  }

  getConnection(id: string): ConnectionRow | null {
    const row = this.db.prepare("SELECT * FROM connections WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? this.connectionFromRow(row) : null;
  }

  listConnections(): ConnectionRow[] {
    const rows = this.db.prepare("SELECT * FROM connections ORDER BY created_at ASC").all() as Record<string, unknown>[];
    return rows.map((row) => this.connectionFromRow(row));
  }

  updateConnection(id: string, patch: Partial<Omit<ConnectionRow, "id" | "createdAt" | "updatedAt">>): ConnectionRow | null {
    const existing = this.getConnection(id);
    if (!existing) return null;
    const next = { ...existing, ...patch, updatedAt: nowIso() };
    this.db
      .prepare(
        `UPDATE connections SET name = ?, kind = ?, base_url = ?, secret_ref = ?, default_project_id = ?, default_mode = ?,
           purposes_json = ?, limits_json = ?, enabled = ?, last_health_json = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        next.name,
        next.kind,
        next.baseUrl,
        next.secretRef,
        next.defaultProjectId,
        next.defaultMode,
        JSON.stringify(next.purposes),
        JSON.stringify(next.limits),
        next.enabled ? 1 : 0,
        next.lastHealth ? JSON.stringify(next.lastHealth) : null,
        next.updatedAt,
        id,
      );
    return this.getConnection(id);
  }

  deleteConnection(id: string): boolean {
    const result = this.db.prepare("DELETE FROM connections WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  // -------------------------------------------------------------- secrets

  putSecret(ref: string, ciphertext: string): void {
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO secrets(ref, ciphertext, created_at, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(ref) DO UPDATE SET ciphertext = excluded.ciphertext, updated_at = excluded.updated_at`,
      )
      .run(ref, ciphertext, now, now);
  }

  getSecret(ref: string): string | null {
    const row = this.db.prepare("SELECT ciphertext FROM secrets WHERE ref = ?").get(ref) as { ciphertext?: string } | undefined;
    return row?.ciphertext ?? null;
  }

  deleteSecret(ref: string): void {
    this.db.prepare("DELETE FROM secrets WHERE ref = ?").run(ref);
  }

  // ----------------------------------------------------------------- runs

  createRun(input: Omit<RunRow, "id" | "createdAt" | "startedAt" | "endedAt" | "summary" | "error" | "sessionId">): RunRow {
    const id = randomUUID();
    const createdAt = nowIso();
    this.db
      .prepare(
        `INSERT INTO runs(id, connection_id, purpose, status, input_json, summary_json, error, session_id, created_at, started_at, ended_at, actor)
         VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, ?, NULL, NULL, ?)`,
      )
      .run(id, input.connectionId, input.purpose, input.status, JSON.stringify(input.input), createdAt, input.actor ?? null);
    return this.getRun(id)!;
  }

  private runFromRow(raw: Record<string, unknown>): RunRow {
    return {
      id: String(raw.id),
      connectionId: String(raw.connection_id),
      purpose: String(raw.purpose),
      status: String(raw.status) as RunStatus,
      input: parseJson<Record<string, unknown>>(raw.input_json, {}),
      summary: raw.summary_json ? parseJson<Record<string, unknown> | null>(raw.summary_json, null) : null,
      error: typeof raw.error === "string" ? raw.error : null,
      sessionId: typeof raw.session_id === "string" ? raw.session_id : null,
      createdAt: String(raw.created_at),
      startedAt: typeof raw.started_at === "string" ? raw.started_at : null,
      endedAt: typeof raw.ended_at === "string" ? raw.ended_at : null,
      actor: typeof raw.actor === "string" ? raw.actor : null,
    };
  }

  getRun(id: string): RunRow | null {
    const row = this.db.prepare("SELECT * FROM runs WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? this.runFromRow(row) : null;
  }

  listRuns(limit = 100): RunRow[] {
    const rows = this.db.prepare("SELECT * FROM runs ORDER BY created_at DESC LIMIT ?").all(limit) as Record<string, unknown>[];
    return rows.map((row) => this.runFromRow(row));
  }

  updateRun(
    id: string,
    patch: Partial<Pick<RunRow, "status" | "summary" | "error" | "sessionId" | "startedAt" | "endedAt">>,
  ): RunRow | null {
    const existing = this.getRun(id);
    if (!existing) return null;
    const next = { ...existing, ...patch };
    this.db
      .prepare(
        "UPDATE runs SET status = ?, summary_json = ?, error = ?, session_id = ?, started_at = ?, ended_at = ? WHERE id = ?",
      )
      .run(
        next.status,
        next.summary ? JSON.stringify(next.summary) : null,
        next.error,
        next.sessionId,
        next.startedAt,
        next.endedAt,
        id,
      );
    return this.getRun(id);
  }

  appendRunEvent(runId: string, type: string, payload: Record<string, unknown>): RunEventRow {
    const row = this.db.prepare("SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM run_events WHERE run_id = ?").get(runId) as {
      maxSeq?: number;
    };
    const seq = Number(row?.maxSeq ?? 0) + 1;
    const at = nowIso();
    this.db
      .prepare("INSERT INTO run_events(run_id, seq, at, type, payload_json) VALUES (?, ?, ?, ?, ?)")
      .run(runId, seq, at, type, JSON.stringify(payload));
    return { runId, seq, at, type, payload };
  }

  listRunEvents(runId: string, afterSeq = 0): RunEventRow[] {
    const rows = this.db
      .prepare("SELECT * FROM run_events WHERE run_id = ? AND seq > ? ORDER BY seq ASC")
      .all(runId, afterSeq) as Record<string, unknown>[];
    return rows.map((row) => ({
      runId: String(row.run_id),
      seq: Number(row.seq),
      at: String(row.at),
      type: String(row.type),
      payload: parseJson<Record<string, unknown>>(row.payload_json, {}),
    }));
  }

  // ---------------------------------------------------------- test suites

  createTestSuite(row: {
    id?: string;
    name: string;
    packageName: string | null;
    packageVersion: string | null;
    spec: Record<string, unknown>;
  }): TestSuiteRow {
    const id = row.id ?? randomUUID();
    const createdAt = nowIso();
    this.db
      .prepare("INSERT INTO test_suites(id, name, package_name, package_version, spec_json, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, row.name, row.packageName, row.packageVersion, JSON.stringify(row.spec), createdAt);
    return this.getTestSuite(id)!;
  }

  private testSuiteFromRow(raw: Record<string, unknown>): TestSuiteRow {
    return {
      id: String(raw.id),
      name: String(raw.name),
      packageName: typeof raw.package_name === "string" ? raw.package_name : null,
      packageVersion: typeof raw.package_version === "string" ? raw.package_version : null,
      spec: parseJson<Record<string, unknown>>(raw.spec_json, {}),
      createdAt: String(raw.created_at),
    };
  }

  getTestSuite(id: string): TestSuiteRow | null {
    const row = this.db.prepare("SELECT * FROM test_suites WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? this.testSuiteFromRow(row) : null;
  }

  listTestSuites(): TestSuiteRow[] {
    const rows = this.db.prepare("SELECT * FROM test_suites ORDER BY created_at DESC").all() as Record<string, unknown>[];
    return rows.map((row) => this.testSuiteFromRow(row));
  }

  createTestResult(input: {
    runId?: string | null;
    suiteId?: string | null;
    caseId: string;
    verdict: string;
    details: Record<string, unknown>;
  }): TestResultRow {
    const id = randomUUID();
    const createdAt = nowIso();
    this.db
      .prepare("INSERT INTO test_results(id, run_id, suite_id, case_id, verdict, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, input.runId ?? null, input.suiteId ?? null, input.caseId, input.verdict, JSON.stringify(input.details), createdAt);
    return { id, runId: input.runId ?? null, suiteId: input.suiteId ?? null, caseId: input.caseId, verdict: input.verdict, details: input.details, createdAt };
  }

  listTestResults(runId: string): TestResultRow[] {
    const rows = this.db.prepare("SELECT * FROM test_results WHERE run_id = ? ORDER BY created_at ASC").all(runId) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: String(row.id),
      runId: typeof row.run_id === "string" ? row.run_id : null,
      suiteId: typeof row.suite_id === "string" ? row.suite_id : null,
      caseId: String(row.case_id),
      verdict: String(row.verdict),
      details: parseJson<Record<string, unknown>>(row.details_json, {}),
      createdAt: String(row.created_at),
    }));
  }

  // --------------------------------------------------------- fix proposals

  createFixProposal(input: Omit<FixProposalRow, "id" | "createdAt">): FixProposalRow {
    const id = randomUUID();
    const createdAt = nowIso();
    this.db
      .prepare(
        `INSERT INTO fix_proposals(id, package_name, package_version, connection_id, base_digest, edits_json, summary, base_report_json, proposed_report_json, status, created_at, applied_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.packageName,
        input.packageVersion,
        input.connectionId,
        input.baseDigest,
        JSON.stringify(input.edits),
        input.summary,
        input.baseReport ? JSON.stringify(input.baseReport) : null,
        input.proposedReport ? JSON.stringify(input.proposedReport) : null,
        input.status,
        createdAt,
        input.appliedVersion,
      );
    return this.getFixProposal(id)!;
  }

  private fixProposalFromRow(raw: Record<string, unknown>): FixProposalRow {
    return {
      id: String(raw.id),
      packageName: String(raw.package_name),
      packageVersion: String(raw.package_version),
      connectionId: typeof raw.connection_id === "string" ? raw.connection_id : null,
      baseDigest: String(raw.base_digest),
      edits: parseJson<Array<{ path: string; content: string }>>(raw.edits_json, []),
      summary: typeof raw.summary === "string" ? raw.summary : null,
      baseReport: raw.base_report_json ? parseJson<Record<string, unknown> | null>(raw.base_report_json, null) : null,
      proposedReport: raw.proposed_report_json ? parseJson<Record<string, unknown> | null>(raw.proposed_report_json, null) : null,
      status: String(raw.status),
      createdAt: String(raw.created_at),
      appliedVersion: typeof raw.applied_version === "string" ? raw.applied_version : null,
    };
  }

  getFixProposal(id: string): FixProposalRow | null {
    const row = this.db.prepare("SELECT * FROM fix_proposals WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? this.fixProposalFromRow(row) : null;
  }

  listFixProposals(packageName: string, packageVersion: string): FixProposalRow[] {
    const rows = this.db
      .prepare("SELECT * FROM fix_proposals WHERE package_name = ? AND package_version = ? ORDER BY created_at DESC")
      .all(packageName, packageVersion) as Record<string, unknown>[];
    return rows.map((row) => this.fixProposalFromRow(row));
  }

  updateFixProposal(id: string, patch: Partial<Pick<FixProposalRow, "status" | "appliedVersion">>): FixProposalRow | null {
    const existing = this.getFixProposal(id);
    if (!existing) return null;
    const next = { ...existing, ...patch };
    this.db.prepare("UPDATE fix_proposals SET status = ?, applied_version = ? WHERE id = ?").run(next.status, next.appliedVersion, id);
    return this.getFixProposal(id);
  }

  // -------------------------------------------------------------- reviews

  private reviewFromRow(raw: Record<string, unknown>): ReviewRow {
    return {
      id: String(raw.id),
      packageName: String(raw.package_name),
      version: String(raw.version),
      digest: String(raw.digest),
      status: String(raw.status) as ReviewStatus,
      reviewer: String(raw.reviewer),
      note: typeof raw.note === "string" ? raw.note : null,
      createdAt: String(raw.created_at),
      updatedAt: String(raw.updated_at),
    };
  }

  getReview(packageName: string, version: string): ReviewRow | null {
    const row = this.db
      .prepare("SELECT * FROM package_reviews WHERE package_name = ? AND version = ?")
      .get(packageName, version) as Record<string, unknown> | undefined;
    return row ? this.reviewFromRow(row) : null;
  }

  listReviews(packageName?: string): ReviewRow[] {
    const rows = packageName
      ? (this.db
          .prepare("SELECT * FROM package_reviews WHERE package_name = ? ORDER BY updated_at DESC")
          .all(packageName) as Record<string, unknown>[])
      : (this.db.prepare("SELECT * FROM package_reviews ORDER BY updated_at DESC").all() as Record<string, unknown>[]);
    return rows.map((row) => this.reviewFromRow(row));
  }

  setReview(input: {
    packageName: string;
    version: string;
    digest: string;
    status: ReviewStatus;
    reviewer: string;
    note?: string | null;
  }): ReviewRow {
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO package_reviews(id, package_name, version, digest, status, reviewer, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(package_name, version) DO UPDATE SET
           digest = excluded.digest, status = excluded.status, reviewer = excluded.reviewer,
           note = excluded.note, updated_at = excluded.updated_at`,
      )
      .run(
        randomUUID(),
        input.packageName,
        input.version,
        input.digest,
        input.status,
        input.reviewer,
        input.note ?? null,
        now,
        now,
      );
    return this.getReview(input.packageName, input.version)!;
  }

  /** Insert an initial approval only when no review decision exists yet (never overrides a revocation). */
  ensureReviewApproved(input: {
    packageName: string;
    version: string;
    digest: string;
    reviewer: string;
    note?: string | null;
  }): ReviewRow {
    const existing = this.getReview(input.packageName, input.version);
    if (existing) return existing;
    const now = nowIso();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO package_reviews(id, package_name, version, digest, status, reviewer, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'approved', ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        input.packageName,
        input.version,
        input.digest,
        input.reviewer,
        input.note ?? null,
        now,
        now,
      );
    return this.getReview(input.packageName, input.version)!;
  }

  // ---------------------------------------------------------------- audit

  recordAudit(input: {
    actor?: string;
    action: string;
    targetType?: string;
    targetId?: string;
    outcome?: string;
    detail?: Record<string, unknown>;
  }): AuditRow {
    const row: AuditRow = {
      id: randomUUID(),
      at: nowIso(),
      actor: input.actor ?? "local",
      action: input.action,
      targetType: input.targetType ?? null,
      targetId: input.targetId ?? null,
      outcome: input.outcome ?? "success",
      detail: input.detail ?? null,
    };
    this.db
      .prepare("INSERT INTO audit_events(id, at, actor, action, target_type, target_id, outcome, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(row.id, row.at, row.actor, row.action, row.targetType, row.targetId, row.outcome, row.detail ? JSON.stringify(row.detail) : null);
    return row;
  }

  // ---------------------------------------------------------- package meta

  private metaFromRow(raw: Record<string, unknown>): PackageMetaRow {
    return {
      packageName: String(raw.package_name),
      ownerId: Number(raw.owner_id ?? 0),
      ownerUsername: String(raw.owner_username ?? "AgentHUB 官方"),
      packageType: raw.package_type === "apkg" ? "apkg" : "plain",
      category: String(raw.category ?? "productivity"),
      icon: typeof raw.icon === "string" ? raw.icon : null,
      downloads: Number(raw.downloads ?? 0),
      installs: Number(raw.installs ?? 0),
      likes: Number(raw.likes ?? 0),
      featured: Number(raw.featured) !== 0,
      titleOverride: typeof raw.title_override === "string" ? raw.title_override : null,
      descriptionOverride: typeof raw.description_override === "string" ? raw.description_override : null,
      tagsOverride: raw.tags_override_json ? parseJson<string[] | null>(raw.tags_override_json, null) : null,
      createdAt: String(raw.created_at),
      updatedAt: String(raw.updated_at),
    };
  }

  ensurePackageMeta(
    packageName: string,
    defaults: Partial<Pick<PackageMetaRow, "ownerId" | "ownerUsername" | "packageType" | "category" | "icon" | "featured">> = {},
  ): PackageMetaRow {
    const existing = this.getPackageMeta(packageName);
    if (existing) return existing;
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO package_meta(package_name, owner_id, owner_username, package_type, category, icon, downloads, installs, likes, featured, title_override, description_override, tags_override_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, ?, NULL, NULL, NULL, ?, ?)`,
      )
      .run(
        packageName,
        defaults.ownerId ?? 0,
        defaults.ownerUsername ?? "AgentHUB 官方",
        defaults.packageType === "apkg" ? "apkg" : "plain",
        defaults.category ?? "productivity",
        defaults.icon ?? null,
        defaults.featured ? 1 : 0,
        now,
        now,
      );
    return this.getPackageMeta(packageName)!;
  }

  getPackageMeta(packageName: string): PackageMetaRow | null {
    const row = this.db.prepare("SELECT * FROM package_meta WHERE package_name = ?").get(packageName) as
      | Record<string, unknown>
      | undefined;
    return row ? this.metaFromRow(row) : null;
  }

  updatePackageMeta(
    packageName: string,
    patch: Partial<
      Pick<
        PackageMetaRow,
        | "ownerId"
        | "ownerUsername"
        | "packageType"
        | "category"
        | "icon"
        | "featured"
        | "titleOverride"
        | "descriptionOverride"
        | "tagsOverride"
      >
    >,
  ): PackageMetaRow | null {
    const existing = this.getPackageMeta(packageName);
    if (!existing) return null;
    const next = { ...existing, ...patch, updatedAt: nowIso() };
    this.db
      .prepare(
        `UPDATE package_meta SET owner_id = ?, owner_username = ?, package_type = ?, category = ?, icon = ?, featured = ?,
           title_override = ?, description_override = ?, tags_override_json = ?, updated_at = ? WHERE package_name = ?`,
      )
      .run(
        next.ownerId,
        next.ownerUsername,
        next.packageType === "apkg" ? "apkg" : "plain",
        next.category,
        next.icon,
        next.featured ? 1 : 0,
        next.titleOverride,
        next.descriptionOverride,
        next.tagsOverride ? JSON.stringify(next.tagsOverride) : null,
        next.updatedAt,
        packageName,
      );
    return this.getPackageMeta(packageName);
  }

  incrementPackageStat(packageName: string, field: "downloads" | "installs" | "likes", delta = 1): PackageMetaRow {
    this.ensurePackageMeta(packageName);
    const column = field === "downloads" ? "downloads" : field === "installs" ? "installs" : "likes";
    this.db
      .prepare(`UPDATE package_meta SET ${column} = MAX(0, ${column} + ?), updated_at = ? WHERE package_name = ?`)
      .run(delta, nowIso(), packageName);
    return this.getPackageMeta(packageName)!;
  }

  isPackageLiked(packageName: string, userId: number): boolean {
    const row = this.db
      .prepare("SELECT 1 AS ok FROM package_likes WHERE package_name = ? AND user_id = ?")
      .get(packageName, userId);
    return Boolean(row);
  }

  togglePackageLike(packageName: string, userId: number): { liked: boolean; likes: number } {
    this.ensurePackageMeta(packageName);
    const existing = this.isPackageLiked(packageName, userId);
    if (existing) {
      this.db.prepare("DELETE FROM package_likes WHERE package_name = ? AND user_id = ?").run(packageName, userId);
    } else {
      this.db
        .prepare("INSERT OR IGNORE INTO package_likes(package_name, user_id, created_at) VALUES (?, ?, ?)")
        .run(packageName, userId, nowIso());
    }
    const meta = this.incrementPackageStat(packageName, "likes", existing ? -1 : 1);
    return { liked: !existing, likes: meta.likes };
  }

  listLikedPackageNames(userId: number): string[] {
    const rows = this.db
      .prepare("SELECT package_name FROM package_likes WHERE user_id = ? ORDER BY created_at DESC")
      .all(userId) as Array<{ package_name?: unknown }>;
    return rows.map((row) => String(row.package_name));
  }

  // -------------------------------------------------------------- sessions

  createSession(input: {
    sidHash: string;
    userId: number;
    username: string;
    role: string;
    email?: string | null;
    providerId?: string | null;
    externalUserId?: string | null;
    providerRole?: string | null;
    createdAt?: string;
    expiresAt: string;
  }): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO sessions(sid_hash, user_id, username, role, email, provider_id, external_user_id, provider_role, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.sidHash,
        input.userId,
        input.username,
        input.role,
        input.email ?? null,
        input.providerId ?? null,
        input.externalUserId ?? null,
        input.providerRole ?? null,
        input.createdAt ?? nowIso(),
        input.expiresAt,
      );
  }

  getSession(sidHash: string): SessionRow | null {
    const row = this.db.prepare("SELECT * FROM sessions WHERE sid_hash = ?").get(sidHash) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    const session: SessionRow = {
      sidHash: String(row.sid_hash),
      userId: Number(row.user_id),
      username: String(row.username),
      role: String(row.role),
      email: typeof row.email === "string" ? row.email : null,
      providerId: typeof row.provider_id === "string" ? row.provider_id : null,
      externalUserId: typeof row.external_user_id === "string" ? row.external_user_id : null,
      providerRole: typeof row.provider_role === "string" ? row.provider_role : null,
      createdAt: String(row.created_at),
      expiresAt: String(row.expires_at),
    };
    if (Date.parse(session.expiresAt) <= Date.now()) {
      this.deleteSession(sidHash);
      return null;
    }
    return session;
  }

  deleteSession(sidHash: string): void {
    this.db.prepare("DELETE FROM sessions WHERE sid_hash = ?").run(sidHash);
  }

  pruneSessions(now = new Date().toISOString()): void {
    this.db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now);
  }

  // ------------------------------------------------------ accounts & identities

  getAccount(id: number): AccountRow | null {
    const row = this.db.prepare("SELECT * FROM accounts WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: Number(row.id),
      username: String(row.username ?? ""),
      email: typeof row.email === "string" ? row.email : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  private externalIdentityFromRow(raw: Record<string, unknown>): ExternalIdentityRow {
    return {
      providerId: String(raw.provider_id),
      externalUserId: String(raw.external_user_id),
      accountId: Number(raw.account_id),
      username: String(raw.username),
      email: typeof raw.email === "string" ? raw.email : null,
      providerRole: String(raw.provider_role ?? "user"),
      createdAt: String(raw.created_at),
      updatedAt: String(raw.updated_at),
    };
  }

  getExternalIdentity(providerId: string, externalUserId: string): ExternalIdentityRow | null {
    const row = this.db
      .prepare("SELECT * FROM external_identities WHERE provider_id = ? AND external_user_id = ?")
      .get(providerId, externalUserId) as Record<string, unknown> | undefined;
    return row ? this.externalIdentityFromRow(row) : null;
  }

  listExternalIdentities(accountId: number): ExternalIdentityRow[] {
    const rows = this.db
      .prepare("SELECT * FROM external_identities WHERE account_id = ? ORDER BY created_at ASC")
      .all(accountId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.externalIdentityFromRow(row));
  }

  /**
   * Resolve a verified provider identity to a canonical AgentHUB account.
   * First login from a provider creates the account; the legacy `default`
   * provider prefers the old numeric platform id as account id so existing
   * ownership rows stay attached.
   */
  resolveExternalIdentity(input: {
    providerId: string;
    externalUserId: string;
    username: string;
    email?: string | null;
    providerRole: string;
  }): { accountId: number; created: boolean } {
    const now = nowIso();
    const existing = this.getExternalIdentity(input.providerId, input.externalUserId);
    if (existing) {
      this.db
        .prepare("UPDATE external_identities SET username = ?, email = ?, provider_role = ?, updated_at = ? WHERE provider_id = ? AND external_user_id = ?")
        .run(input.username, input.email ?? null, input.providerRole, now, input.providerId, input.externalUserId);
      this.db
        .prepare("UPDATE accounts SET username = ?, email = COALESCE(?, email), updated_at = ? WHERE id = ?")
        .run(input.username, input.email ?? null, now, existing.accountId);
      return { accountId: existing.accountId, created: false };
    }
    let accountId: number | null = null;
    if (input.providerId === "default" && /^\d+$/.test(input.externalUserId)) {
      const numeric = Number(input.externalUserId);
      if (Number.isSafeInteger(numeric) && numeric > 0 && !this.getAccount(numeric)) {
        this.db
          .prepare("INSERT INTO accounts(id, username, email, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
          .run(numeric, input.username, input.email ?? null, now, now);
        accountId = numeric;
      }
    }
    if (accountId === null) {
      const result = this.db
        .prepare("INSERT INTO accounts(username, email, created_at, updated_at) VALUES (?, ?, ?, ?)")
        .run(input.username, input.email ?? null, now, now);
      accountId = Number(result.lastInsertRowid);
    }
    this.db
      .prepare(
        `INSERT INTO external_identities(provider_id, external_user_id, account_id, username, email, provider_role, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(input.providerId, input.externalUserId, accountId, input.username, input.email ?? null, input.providerRole, now, now);
    return { accountId, created: true };
  }

  /** Attach an additional provider identity to an existing account. */
  linkExternalIdentity(
    accountId: number,
    input: { providerId: string; externalUserId: string; username: string; email?: string | null; providerRole: string },
  ): "linked" | "already_linked" | "conflict" {
    const existing = this.getExternalIdentity(input.providerId, input.externalUserId);
    const now = nowIso();
    if (existing) {
      if (existing.accountId !== accountId) return "conflict";
      this.db
        .prepare("UPDATE external_identities SET username = ?, email = ?, provider_role = ?, updated_at = ? WHERE provider_id = ? AND external_user_id = ?")
        .run(input.username, input.email ?? null, input.providerRole, now, input.providerId, input.externalUserId);
      return "already_linked";
    }
    this.db
      .prepare(
        `INSERT INTO external_identities(provider_id, external_user_id, account_id, username, email, provider_role, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(input.providerId, input.externalUserId, accountId, input.username, input.email ?? null, input.providerRole, now, now);
    return "linked";
  }

  unlinkExternalIdentity(accountId: number, providerId: string): boolean {
    const result = this.db
      .prepare("DELETE FROM external_identities WHERE account_id = ? AND provider_id = ?")
      .run(accountId, providerId);
    return Number(result.changes) > 0;
  }

  // ---------------------------------------------------------- access tokens

  createAccessToken(input: {
    id: string;
    accountId: number;
    name: string;
    tokenHash: string;
    prefix: string;
    role: string;
    providerId?: string | null;
    externalUserId?: string | null;
    expiresAt?: string | null;
  }): AccessTokenRow {
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO access_tokens(id, account_id, name, token_hash, prefix, role, provider_id, external_user_id, created_at, last_used_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        input.id,
        input.accountId,
        input.name,
        input.tokenHash,
        input.prefix,
        input.role === "admin" ? "admin" : "user",
        input.providerId ?? null,
        input.externalUserId ?? null,
        now,
        input.expiresAt ?? null,
      );
    return this.getAccessToken(input.id)!;
  }

  private accessTokenFromRow(raw: Record<string, unknown>): AccessTokenRow {
    return {
      id: String(raw.id),
      accountId: Number(raw.account_id),
      name: String(raw.name),
      prefix: String(raw.prefix),
      role: String(raw.role ?? "user"),
      providerId: typeof raw.provider_id === "string" ? raw.provider_id : null,
      externalUserId: typeof raw.external_user_id === "string" ? raw.external_user_id : null,
      createdAt: String(raw.created_at),
      lastUsedAt: typeof raw.last_used_at === "string" ? raw.last_used_at : null,
      expiresAt: typeof raw.expires_at === "string" ? raw.expires_at : null,
    };
  }

  getAccessToken(id: string): AccessTokenRow | null {
    const row = this.db.prepare("SELECT * FROM access_tokens WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? this.accessTokenFromRow(row) : null;
  }

  findAccessTokenByHash(tokenHash: string): AccessTokenRow | null {
    const row = this.db.prepare("SELECT * FROM access_tokens WHERE token_hash = ?").get(tokenHash) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    const token = this.accessTokenFromRow(row);
    if (token.expiresAt && Date.parse(token.expiresAt) <= Date.now()) return null;
    this.db.prepare("UPDATE access_tokens SET last_used_at = ? WHERE id = ?").run(nowIso(), token.id);
    return token;
  }

  listAccessTokens(accountId: number): AccessTokenRow[] {
    const rows = this.db
      .prepare("SELECT * FROM access_tokens WHERE account_id = ? ORDER BY created_at DESC")
      .all(accountId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.accessTokenFromRow(row));
  }

  revokeAccessToken(accountId: number, id: string): boolean {
    const result = this.db.prepare("DELETE FROM access_tokens WHERE id = ? AND account_id = ?").run(id, accountId);
    return Number(result.changes) > 0;
  }

  listAudit(limit = 100): AuditRow[] {
    const rows = this.db.prepare("SELECT * FROM audit_events ORDER BY at DESC, rowid DESC LIMIT ?").all(limit) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: String(row.id),
      at: String(row.at),
      actor: String(row.actor),
      action: String(row.action),
      targetType: typeof row.target_type === "string" ? row.target_type : null,
      targetId: typeof row.target_id === "string" ? row.target_id : null,
      outcome: String(row.outcome),
      detail: row.detail_json ? parseJson<Record<string, unknown> | null>(row.detail_json, null) : null,
    }));
  }

  pruneAudit(beforeIso: string): number {
    const result = this.db.prepare("DELETE FROM audit_events WHERE at < ?").run(beforeIso);
    return Number(result.changes ?? 0);
  }

  getAdminCounts(): {
    packages: number;
    versions: number;
    publishedVersions: number;
    imports: number;
    accounts: number;
    identities: number;
    accessTokens: number;
    connections: number;
    runs: number;
    audits: number;
  } {
    const count = (sql: string): number => {
      const row = this.db.prepare(sql).get() as { n?: number } | undefined;
      return Number(row?.n ?? 0);
    };
    return {
      packages: count("SELECT COUNT(*) AS n FROM packages"),
      versions: count("SELECT COUNT(*) AS n FROM package_versions"),
      publishedVersions: count("SELECT COUNT(*) AS n FROM package_versions WHERE status = 'published'"),
      imports: count("SELECT COUNT(*) AS n FROM imports"),
      accounts: count("SELECT COUNT(*) AS n FROM accounts"),
      identities: count("SELECT COUNT(*) AS n FROM external_identities"),
      accessTokens: count("SELECT COUNT(*) AS n FROM access_tokens"),
      connections: count("SELECT COUNT(*) AS n FROM connections"),
      runs: count("SELECT COUNT(*) AS n FROM runs"),
      audits: count("SELECT COUNT(*) AS n FROM audit_events"),
    };
  }
}

export { asRecord };
