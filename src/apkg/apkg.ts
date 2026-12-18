import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ServiceError } from "../errors.ts";

export const APKG_MAGIC = Buffer.concat([Buffer.from("APKG2", "utf8"), Buffer.alloc(11)]);
export const APKG_FORMAT_VERSION = 2;

export interface ApkgPackageMeta {
  name: string;
  title: string;
  description?: string;
  version?: string;
  channel?: string;
  buyer?: string;
}

export interface ApkgLicense {
  expiresAt?: string;
  maxImports?: number;
}

export interface ApkgHeader extends ApkgPackageMeta {
  recipient: string;
  license: ApkgLicense;
}

export interface ApkgPackResult {
  bytes: Buffer;
  header: ApkgHeader;
  fingerprint: string;
}

export interface NormalizedApkgOptions {
  harden: boolean;
  hardenPython: boolean;
  pythonBytecode: boolean;
  compilePython: boolean;
  stripPythonDocstrings: boolean;
  watermarkMd: boolean;
  expiresAt: string | null;
  maxImports: number;
}

export interface ApkgCapabilities {
  available: boolean;
  recipientId: string | null;
  customer: string | null;
  watermarkAvailable: boolean;
  error?: string;
}

export interface ApkgPackMeta {
  name: string;
  title: string;
  description?: string;
  version: string;
  channel?: string;
}

export interface ApkgBackend {
  status(): ApkgCapabilities;
  pack(zip: Buffer, options: NormalizedApkgOptions, meta: ApkgPackMeta): Promise<ApkgPackResult>;
}

export function isApkgBytes(data: Uint8Array): boolean {
  return data.length > APKG_MAGIC.length && Buffer.from(data.subarray(0, APKG_MAGIC.length)).equals(APKG_MAGIC);
}

/** Parse the display-only plaintext header. Content is never decrypted here. */
export function readApkgHeader(data: Uint8Array): ApkgHeader {
  if (!isApkgBytes(data)) throw new Error("不是 .apkg 加密配置包");
  const buffer = Buffer.from(data);
  let offset = APKG_MAGIC.length;
  if (buffer.length < offset + 4) throw new Error("包元信息损坏");
  const formatVersion = buffer.readUInt16LE(offset);
  if (formatVersion !== APKG_FORMAT_VERSION) throw new Error(`不支持的 .apkg 格式版本: ${formatVersion}`);
  offset += 2;
  const headerLength = buffer.readUInt16LE(offset);
  offset += 2;
  if (headerLength <= 0 || headerLength > 4096 || buffer.length < offset + headerLength) throw new Error("包元信息损坏");
  const headerJson = buffer.subarray(offset, offset + headerLength).toString("utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(headerJson);
  } catch {
    throw new Error("包元信息损坏");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("包元信息损坏");
  const record = parsed as Record<string, unknown>;
  if (typeof record.name !== "string" || !record.name.trim()) throw new Error("加密包缺少包名");
  if (typeof record.title !== "string" || !record.title.trim()) throw new Error("加密包缺少标题");
  if (typeof record.version !== "string" || !record.version.trim()) throw new Error("加密包头部缺少版本号");
  if (typeof record.recipient !== "string" || !record.recipient.trim()) throw new Error("加密包缺少接收方标识");
  const licenseRaw = record.license && typeof record.license === "object" && !Array.isArray(record.license)
    ? (record.license as Record<string, unknown>)
    : {};
  const license: ApkgLicense = {};
  if (typeof licenseRaw.expiresAt === "string" && licenseRaw.expiresAt.trim()) license.expiresAt = licenseRaw.expiresAt.trim();
  if (typeof licenseRaw.maxImports === "number" && Number.isFinite(licenseRaw.maxImports) && licenseRaw.maxImports >= 0) {
    license.maxImports = Math.floor(licenseRaw.maxImports);
  }
  const header: ApkgHeader = {
    name: record.name.trim(),
    title: record.title.trim(),
    recipient: record.recipient.trim(),
    license,
  };
  for (const key of ["description", "version", "channel", "buyer"] as const) {
    if (typeof record[key] === "string" && (record[key] as string).trim()) {
      header[key] = (record[key] as string).trim();
    }
  }
  return header;
}

export function sha256Hex(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

const BOOLEAN_OPTIONS = ["harden", "hardenPython", "pythonBytecode", "compilePython", "stripPythonDocstrings", "watermarkMd"] as const;

export function normalizeApkgOptions(raw: unknown): NormalizedApkgOptions {
  const record = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  if (raw !== undefined && (typeof raw !== "object" || raw === null || Array.isArray(raw))) {
    throw new ServiceError(400, "apkgOptions 必须是 JSON 对象", { code: "bad_request" });
  }
  const flags: Record<string, boolean> = {};
  for (const key of BOOLEAN_OPTIONS) {
    const value = record[key];
    if (value === undefined || value === null) flags[key] = false;
    else if (typeof value === "boolean") flags[key] = value;
    else throw new ServiceError(400, `apkgOptions.${key} 必须是布尔值`, { code: "bad_request" });
  }
  if (flags.pythonBytecode && flags.compilePython) {
    throw new ServiceError(400, "pythonBytecode 与 compilePython 不能同时开启", { code: "bad_request" });
  }
  if (flags.stripPythonDocstrings && !flags.compilePython) {
    throw new ServiceError(400, "stripPythonDocstrings 需要同时开启 compilePython", { code: "bad_request" });
  }
  let expiresAt: string | null = null;
  if (record.expiresAt !== undefined && record.expiresAt !== null && record.expiresAt !== "") {
    if (typeof record.expiresAt !== "string") throw new ServiceError(400, "apkgOptions.expiresAt 必须是日期字符串", { code: "bad_request" });
    const value = record.expiresAt.trim();
    if (!/^\d{4}-\d{2}-\d{2}(?:[T ].*)?$/.test(value) || Number.isNaN(Date.parse(value))) {
      throw new ServiceError(400, "apkgOptions.expiresAt 必须是 YYYY-MM-DD 或 ISO 时间", { code: "bad_request" });
    }
    expiresAt = value;
  }
  let maxImports = 0;
  if (record.maxImports !== undefined && record.maxImports !== null) {
    if (typeof record.maxImports !== "number" || !Number.isInteger(record.maxImports) || record.maxImports < 0 || record.maxImports > 1_000_000) {
      throw new ServiceError(400, "apkgOptions.maxImports 必须是 0 到 1000000 的整数", { code: "bad_request" });
    }
    maxImports = record.maxImports;
  }
  return {
    harden: flags.harden,
    hardenPython: flags.hardenPython,
    pythonBytecode: flags.pythonBytecode,
    compilePython: flags.compilePython,
    stripPythonDocstrings: flags.stripPythonDocstrings,
    watermarkMd: flags.watermarkMd,
    expiresAt,
    maxImports,
  };
}

export function apkgOptionsToJson(options: NormalizedApkgOptions): Record<string, unknown> {
  return {
    harden: options.harden,
    hardenPython: options.hardenPython,
    pythonBytecode: options.pythonBytecode,
    compilePython: options.compilePython,
    stripPythonDocstrings: options.stripPythonDocstrings,
    watermarkMd: options.watermarkMd,
    expiresAt: options.expiresAt,
    maxImports: options.maxImports,
  };
}

function decodeIdentityKey(raw: unknown): Buffer | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const normalized = raw.trim().replace(/-/g, "+").replace(/_/g, "/");
  try {
    const buf = Buffer.from(normalized, "base64");
    return buf.length === 32 ? buf : null;
  } catch {
    return null;
  }
}

function identityPublicId(publicKey: Buffer): string {
  return `r_${createHash("sha256").update(publicKey).digest("hex").slice(0, 16)}`;
}

function exeCandidates(base: string): string[] {
  return process.platform === "win32" ? [`${base}.exe`, base] : [base, `${base}.exe`];
}

export interface BinaryApkgBackendOptions {
  dataDir: string;
  binPath?: string;
  recipientPath?: string;
  customer?: string;
  apkgToolPath?: string;
  timeoutMs?: number;
}

/**
 * Runs the full/server-side `apkg-publisher pack` binary as a fixed-argv
 * subprocess. AgentHUB never receives private keys and never needs `seal`:
 * it only needs the public recipient JSON (`--recipient`) and the pack build.
 */
export class BinaryApkgBackend implements ApkgBackend {
  private readonly dataDir: string;
  private readonly binOption?: string;
  private readonly recipientOption?: string;
  private readonly customerValue: string;
  private readonly apkgToolOption?: string;
  private readonly timeoutMs: number;

  constructor(options: BinaryApkgBackendOptions) {
    this.dataDir = options.dataDir;
    this.binOption = (options.binPath ?? process.env.AGENTHUB_APKG_BIN ?? "").trim() || undefined;
    this.recipientOption = (options.recipientPath ?? process.env.AGENTHUB_APKG_RECIPIENT ?? "").trim() || undefined;
    this.customerValue = (options.customer ?? process.env.AGENTHUB_APKG_CUSTOMER ?? "").trim();
    this.apkgToolOption = (options.apkgToolPath ?? process.env.AGENTHUB_APKG_TOOL ?? "").trim() || undefined;
    const timeoutRaw = options.timeoutMs ?? Number(process.env.AGENTHUB_APKG_TIMEOUT_MS ?? 300000);
    this.timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw >= 1000 ? Math.floor(timeoutRaw) : 300000;
  }

  private resolveBin(): string | null {
    if (this.binOption) return this.binOption;
    const candidates = [
      ...exeCandidates(join(this.dataDir, "bin", "apkg-publisher")),
      ...exeCandidates(join(process.cwd(), "bin", "apkg-publisher")),
    ];
    for (const candidate of candidates) {
      try {
        if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
      } catch {
        // keep looking
      }
    }
    return null;
  }

  status(): ApkgCapabilities {
    const bin = this.resolveBin();
    const recipientPath = this.recipientOption;
    if (!bin) {
      return {
        available: false,
        recipientId: null,
        customer: this.customerValue || null,
        watermarkAvailable: Boolean(this.customerValue),
        error: "未配置服务端 apkg-publisher 可执行文件（AGENTHUB_APKG_BIN）",
      };
    }
    try {
      if (!existsSync(bin)) throw new Error("binary missing");
    } catch {
      return {
        available: false,
        recipientId: null,
        customer: this.customerValue || null,
        watermarkAvailable: Boolean(this.customerValue),
        error: "apkg-publisher 可执行文件不可用",
      };
    }
    if (!recipientPath) {
      return {
        available: false,
        recipientId: null,
        customer: this.customerValue || null,
        watermarkAvailable: Boolean(this.customerValue),
        error: "未配置接收方公钥文件（AGENTHUB_APKG_RECIPIENT）",
      };
    }
    try {
      const parsed = JSON.parse(readFileSync(recipientPath, "utf8")) as Record<string, unknown>;
      const publicKey = decodeIdentityKey(parsed.publicKey);
      if (!publicKey) throw new Error("invalid recipient public key");
      const computed = identityPublicId(publicKey);
      if (typeof parsed.id === "string" && parsed.id && parsed.id !== computed) throw new Error("recipient id mismatch");
      return {
        available: true,
        recipientId: computed,
        customer: this.customerValue || null,
        watermarkAvailable: Boolean(this.customerValue),
      };
    } catch {
      return {
        available: false,
        recipientId: null,
        customer: this.customerValue || null,
        watermarkAvailable: Boolean(this.customerValue),
        error: "接收方公钥文件不可读或格式无效",
      };
    }
  }

  async pack(zip: Buffer, options: NormalizedApkgOptions, meta: ApkgPackMeta): Promise<ApkgPackResult> {
    const caps = this.status();
    if (!caps.available) {
      throw new ServiceError(503, caps.error ?? "加密打包服务不可用", { code: "apkg_unavailable" });
    }
    const bin = this.resolveBin()!;
    const recipientPath = this.recipientOption!;
    if (options.watermarkMd && !this.customerValue) {
      throw new ServiceError(400, "当前未配置水印客户标识，不能开启 watermarkMd", { code: "apkg_watermark_unavailable" });
    }
    const work = mkdtempSync(join(tmpdir(), "agenthub-apkg-"));
    const inFile = join(work, "bundle.zip");
    const outFile = join(work, "bundle.apkg");
    try {
      writeFileSync(inFile, zip);
      const args = ["pack", "--in", inFile, "--out", outFile, "--recipient", recipientPath];
      if (this.customerValue) args.push("--buyer", this.customerValue);
      if (options.harden) args.push("--harden");
      else if (options.hardenPython) args.push("--harden-python");
      if (options.pythonBytecode) args.push("--python-bytecode");
      if (options.compilePython) args.push("--compile-python");
      if (options.stripPythonDocstrings) args.push("--strip-python-docstrings");
      if (options.watermarkMd) args.push("--watermark-md");
      if (options.expiresAt) args.push("--expires", options.expiresAt);
      if (options.maxImports > 0) args.push("--max-imports", String(options.maxImports));
      if (this.apkgToolOption) args.push("--apkg-tool", this.apkgToolOption);

      const { stdout, stderr, code } = await new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve, reject) => {
        const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, shell: false });
        const outChunks: Buffer[] = [];
        const errChunks: Buffer[] = [];
        let errBytes = 0;
        let killedByTimeout = false;
        const timer = setTimeout(() => {
          killedByTimeout = true;
          child.kill();
        }, this.timeoutMs);
        child.stdout?.on("data", (chunk: Buffer) => {
          if (outChunks.length < 200) outChunks.push(chunk);
        });
        child.stderr?.on("data", (chunk: Buffer) => {
          if (errBytes >= 8192) return;
          const clipped = chunk.subarray(0, 8192 - errBytes);
          errChunks.push(clipped);
          errBytes += clipped.length;
        });
        child.on("error", (error: NodeJS.ErrnoException) => {
          clearTimeout(timer);
          if (error.code === "ENOENT") reject(new ServiceError(503, "apkg-publisher 可执行文件不存在", { code: "apkg_unavailable" }));
          else reject(new ServiceError(500, "无法启动 apkg-publisher", { code: "apkg_spawn_failed" }));
        });
        child.on("close", (exitCode) => {
          clearTimeout(timer);
          if (killedByTimeout) {
            reject(new ServiceError(504, "apkg-publisher 打包超时", { code: "apkg_timeout" }));
            return;
          }
          resolve({
            stdout: Buffer.concat(outChunks).toString("utf8"),
            stderr: Buffer.concat(errChunks).toString("utf8"),
            code: exitCode,
          });
        });
      });
      if (code !== 0) {
        const detail = stderr.trim().replaceAll(work, "<work>").slice(0, 1200);
        throw new ServiceError(422, `apkg 加密打包失败${detail ? `：${detail}` : ""}`, { code: "apkg_pack_failed" });
      }
      if (!existsSync(outFile)) {
        throw new ServiceError(500, `apkg-publisher 未生成输出文件${stdout.trim() ? `：${stdout.trim().slice(0, 400)}` : ""}`, {
          code: "apkg_pack_failed",
        });
      }
      const bytes = readFileSync(outFile);
      let header: ApkgHeader;
      try {
        header = readApkgHeader(bytes);
      } catch (error) {
        throw new ServiceError(500, `apkg-publisher 输出无法识别：${error instanceof Error ? error.message : String(error)}`, {
          code: "apkg_invalid",
        });
      }
      if (header.name !== meta.name || header.version !== meta.version) {
        throw new ServiceError(500, "apkg-publisher 输出头部与发布元数据不一致", { code: "apkg_mismatch" });
      }
      return { bytes, header, fingerprint: sha256Hex(bytes) };
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
}
