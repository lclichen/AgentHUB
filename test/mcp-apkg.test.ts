import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import test from "node:test";
import JSZip from "jszip";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startServer } from "../src/server/app.ts";
import {
  APKG_MAGIC,
  sha256Hex,
  type ApkgBackend,
  type ApkgHeader,
  type ApkgPackMeta,
  type NormalizedApkgOptions,
} from "../src/apkg/apkg.ts";
import { fetchShareFile } from "../src/mcp/share-fetch.ts";

function buildApkgBytes(header: Omit<ApkgHeader, "recipient" | "license"> & { recipient?: string; license?: ApkgHeader["license"]; marker?: string }): Buffer {
  const full: ApkgHeader = {
    name: header.name,
    title: header.title,
    ...(header.description ? { description: header.description } : {}),
    ...(header.version ? { version: header.version } : {}),
    ...(header.channel ? { channel: header.channel } : {}),
    ...(header.buyer ? { buyer: header.buyer } : {}),
    recipient: header.recipient ?? "r_fake",
    license: header.license ?? {},
  };
  const headerJson = Buffer.from(JSON.stringify(full), "utf8");
  const version = Buffer.alloc(2);
  version.writeUInt16LE(2);
  const len = Buffer.alloc(2);
  len.writeUInt16LE(headerJson.length);
  return Buffer.concat([APKG_MAGIC, version, len, headerJson, Buffer.from(header.marker ?? "ENCRYPTED_CIPHERTEXT_ONLY", "utf8")]);
}

function makeFakeApkgBackend(): {
  backend: ApkgBackend;
  calls: Array<{ meta: ApkgPackMeta; options: NormalizedApkgOptions; zipBytes: number; zip: Buffer }>;
} {
  const calls: Array<{ meta: ApkgPackMeta; options: NormalizedApkgOptions; zipBytes: number; zip: Buffer }> = [];
  const backend: ApkgBackend = {
    status: () => ({ available: true, recipientId: "r_fake", customer: "cust-test", watermarkAvailable: true }),
    pack: async (zip, options, meta) => {
      calls.push({ meta, options, zipBytes: zip.length, zip });
      const header: ApkgHeader = {
        name: meta.name,
        title: meta.title,
        ...(meta.description ? { description: meta.description } : {}),
        version: meta.version,
        channel: meta.channel ?? "stable",
        buyer: "cust-test",
        recipient: "r_fake",
        license: {
          ...(options.expiresAt ? { expiresAt: options.expiresAt } : {}),
          ...(options.maxImports > 0 ? { maxImports: options.maxImports } : {}),
        },
      };
      const bytes = buildApkgBytes({ ...header, marker: `FAKE_APKG_CIPHERTEXT_${meta.name}_${meta.version}` });
      return { bytes, header, fingerprint: sha256Hex(bytes) };
    },
  };
  return { backend, calls };
}

async function pluginZip(name: string, version = "1.0.0", skillBody = "Secret plaintext skill body"): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    ".pi/bundle.json",
    JSON.stringify({
      schemaVersion: 3,
      name,
      title: `Title ${name}`,
      description: `Description for ${name}`,
      version,
      tags: ["demo"],
      whenToUse: "Testing",
    }),
  );
  zip.file(".pi/skills/demo/SKILL.md", `---\nname: demo\ndescription: Demo skill\n---\n${skillBody}\n`);
  zip.file("AGENTS.md", "# Rules\n");
  return zip.generateAsync({ type: "nodebuffer" });
}

async function startShareServer(files: Map<string, { body: Buffer; contentType: string }>): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const match = /^\/api\/share\/([A-Za-z0-9_-]+)$/.exec(req.url ?? "");
    const token = match?.[1];
    if (token === "redirect-token-1234567890") {
      res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data" });
      res.end();
      return;
    }
    const entry = token ? files.get(token) : undefined;
    if (!entry) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
      return;
    }
    res.writeHead(200, { "Content-Type": entry.contentType, "Content-Length": entry.body.length });
    res.end(entry.body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}

async function startMockPlatform(): Promise<{ url: string; close: () => Promise<void> }> {
  const user = { id: 701, username: "alice", email: "alice@example.com", role: "user", status: "active" };
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    } catch {
      body = {};
    }
    const json = (status: number, value: unknown): void => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.url === "/api/v1/auth/config") return json(200, { registerMode: "open" });
    if (req.url === "/api/v1/auth/login" && body.username === "alice" && body.password === "alice-pass") {
      return json(200, { accessToken: "a", user });
    }
    if (req.url === "/api/v1/auth/me" && req.headers["x-api-key"] === "sk_alice_platform") {
      return json(200, { user });
    }
    if (req.url === "/api/v1/auth/me") return json(401, { message: "invalid api key" });
    json(404, { error: "not found" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}

async function jsonRequest(url: string, init: RequestInit = {}): Promise<{ status: number; body: any; response: Response }> {
  const response = await fetch(url, init);
  const text = await response.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body, response };
}

function cookieOf(response: Response): string {
  return (response.headers.get("set-cookie") || "").split(";")[0] || "";
}

async function connectMcp(base: string, token: string): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: "agenthub-test-client", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

async function callTool(client: Client, name: string, args: Record<string, unknown> = {}): Promise<{ raw: any; json: any }> {
  const raw = (await client.callTool({ name, arguments: args })) as any;
  const text = raw.content?.[0]?.text ?? "";
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { raw, json };
}

test("HTTP MCP publishes via share_file, supports APKG packages without plaintext export, and authenticates users", async (t) => {
  const platform = await startMockPlatform();
  const shareFiles = new Map<string, { body: Buffer; contentType: string }>();
  const share = await startShareServer(shareFiles);
  const { backend, calls } = makeFakeApkgBackend();
  const dataDir = mkdtempSync(join(tmpdir(), "agenthub-mcp-apkg-"));
  const server = await startServer({
    port: 0,
    host: "127.0.0.1",
    dataDir,
    masterKey: "mcp-apkg-master-key",
    platformUrl: platform.url,
    seedBuiltins: false,
    apiToken: "service-token-123",
    shareOrigins: [share.url],
    apkgBackend: backend,
  });
  t.after(async () => {
    await server.close();
    rmSync(dataDir, { recursive: true, force: true });
    await share.close();
    await platform.close();
  });
  const base = server.url;

  // Ordinary user logs in and mints an AgentHUB access token for MCP.
  const login = await jsonRequest(`${base}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "alice", password: "alice-pass" }),
  });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const cookie = cookieOf(login.response);
  const tokenRes = await jsonRequest(`${base}/api/v1/auth/tokens`, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "publisher-agent" }),
  });
  assert.equal(tokenRes.status, 201, JSON.stringify(tokenRes.body));
  const accessToken = tokenRes.body.token as string;

  // Unauthenticated MCP is rejected; wrong token rejected.
  const unauthorized = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  assert.equal(unauthorized.status, 401);
  const wrongToken = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer ahub_wrong" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  assert.equal(wrongToken.status, 401);

  const client = await connectMcp(base, accessToken);
  t.after(async () => {
    await client.close().catch(() => {});
  });
  const tools = await client.listTools();
  const toolNames = tools.tools.map((tool) => tool.name);
  for (const expected of [
    "agenthub_whoami",
    "agenthub_search_packages",
    "agenthub_get_package",
    "agenthub_validate_bundle",
    "agenthub_preview_publish",
    "agenthub_publish_package",
    "agenthub_update_package_meta",
    "agenthub_export_bundle",
  ]) {
    assert.ok(toolNames.includes(expected), `missing tool ${expected}`);
  }

  const whoami = await callTool(client, "agenthub_whoami");
  assert.equal(whoami.json.user.username, "alice");
  assert.equal(whoami.json.user.role, "user");
  assert.equal(whoami.json.apkg.available, true);
  assert.equal(whoami.json.shareOriginsConfigured, true);

  const plainShareUrl = `${share.url}/api/share/plain-token-1234567890`;
  const plainZip = await pluginZip("mcp-plain", "1.0.0");
  shareFiles.set("plain-token-1234567890", { body: plainZip, contentType: "application/zip" });

  const validated = await callTool(client, "agenthub_validate_bundle", { shareUrl: plainShareUrl, filename: "mcp-plain.zip" });
  assert.equal(validated.raw.isError, undefined);
  assert.equal(validated.json.packageType, "plain");
  assert.equal(validated.json.validation.ok, true);
  assert.equal(validated.json.package.name, "mcp-plain");

  const previewPlain = await callTool(client, "agenthub_preview_publish", {
    shareUrl: plainShareUrl,
    filename: "mcp-plain.zip",
    packageType: "plain",
  });
  assert.equal(previewPlain.raw.isError, undefined, JSON.stringify(previewPlain.json));
  assert.equal(previewPlain.json.packageType, "plain");
  assert.equal(previewPlain.json.canPublish, true);
  const publishPlain = await callTool(client, "agenthub_publish_package", {
    importId: previewPlain.json.import.id,
    title: "MCP Plain Package",
  });
  assert.equal(publishPlain.raw.isError, undefined, JSON.stringify(publishPlain.json));
  assert.equal(publishPlain.json.version.packageType, "plain");
  assert.equal(publishPlain.json.package.title, "MCP Plain Package");
  const authHeaders = { Authorization: `Bearer ${accessToken}` };
  const plainExport = await fetch(`${base}/api/v1/packages/mcp-plain/versions/1.0.0/export`, { headers: authHeaders });
  assert.equal(plainExport.status, 200);
  assert.equal(plainExport.headers.get("content-type"), "application/zip");

  // Share fetch security checks.
  await assert.rejects(
    () => fetchShareFile(`${share.url}/api/share/redirect-token-1234567890`, { origins: [share.url] }),
    (error: any) => error.code === "share_fetch_redirect",
  );
  await assert.rejects(
    () => fetchShareFile(`${share.url}/api/share/plain-token-1234567890`, { origins: ["http://other.local"] }),
    (error: any) => error.code === "share_origin_not_allowed",
  );
  await assert.rejects(
    () => fetchShareFile(`${share.url}/api/other`, { origins: [share.url] }),
    (error: any) => error.code === "share_url_invalid",
  );
  await assert.rejects(
    () => fetchShareFile(`${share.url}/api/share/plain-token-1234567890`, { origins: [] }),
    (error: any) => error.code === "share_origin_not_configured",
  );

  // Pack-on-publish: plaintext zip uploaded as APKG; only encrypted .apkg is stored/exportable.
  const apkgSourceShare = `${share.url}/api/share/apkg-source-1234567890`;
  const apkgSourceZip = await pluginZip("packed-agent", "1.0.0", "TOP_SECRET_SKILL_CONTENT");
  shareFiles.set("apkg-source-1234567890", { body: apkgSourceZip, contentType: "application/zip" });
  const previewPacked = await callTool(client, "agenthub_preview_publish", {
    shareUrl: apkgSourceShare,
    filename: "packed-agent.zip",
    packageType: "apkg",
    apkgOptions: { harden: true, expiresAt: "2030-01-01", maxImports: 5 },
  });
  assert.equal(previewPacked.raw.isError, undefined, JSON.stringify(previewPacked.json));
  assert.equal(previewPacked.json.packageType, "apkg");
  assert.equal(previewPacked.json.apkg.mode, "pack-on-publish");
  const publishPacked = await callTool(client, "agenthub_publish_package", {
    importId: previewPacked.json.import.id,
    description: "Encrypted package description",
  });
  assert.equal(publishPacked.raw.isError, undefined, JSON.stringify(publishPacked.json));
  assert.equal(publishPacked.json.version.packageType, "apkg");
  assert.equal(publishPacked.json.version.apkgMeta.mode, "packed");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.harden, true);
  assert.equal(calls[0].options.expiresAt, "2030-01-01");
  assert.equal(calls[0].options.maxImports, 5);
  const packedInputZip = await JSZip.loadAsync(calls[0].zip);
  assert.ok(packedInputZip.file(".pi/bundle.json"));
  assert.match(await packedInputZip.file("AGENTS.md")!.async("string"), /^# Rules/);
  // Artifact/plaintext guards.
  const apkgObjects = readdirSync(join(dataDir, "apkg-artifacts"));
  assert.equal(apkgObjects.length, 1);
  assert.ok(apkgObjects[0].endsWith(".apkg"));
  const storedApkg = readFileSync(join(dataDir, "apkg-artifacts", apkgObjects[0]));
  assert.equal(storedApkg.includes(Buffer.from("TOP_SECRET_SKILL_CONTENT")), false);
  const artifactFiles = readdirSync(join(dataDir, "artifacts"));
  assert.ok(artifactFiles.every((digest) => {
    try {
      return !readFileSync(join(dataDir, "artifacts", digest, ".pi", "bundle.json"), "utf8").includes("packed-agent");
    } catch {
      return true;
    }
  }));
  const filePreview = await jsonRequest(`${base}/api/v1/packages/packed-agent/versions/1.0.0/files/.pi/skills/demo/SKILL.md`, { headers: authHeaders });
  assert.equal(filePreview.status, 403);
  assert.equal(filePreview.body.code, "encrypted_package");
  const packedDetail = await jsonRequest(`${base}/api/v1/packages/packed-agent/versions/1.0.0`, { headers: authHeaders });
  assert.equal(packedDetail.status, 200);
  assert.deepEqual(packedDetail.body.files, []);
  assert.equal(packedDetail.body.filesWithheld, true);
  const packedExport = await fetch(`${base}/api/v1/packages/packed-agent/versions/1.0.0/export`, { headers: authHeaders });
  assert.equal(packedExport.status, 200);
  assert.equal(packedExport.headers.get("content-type"), "application/octet-stream");
  assert.match(packedExport.headers.get("content-disposition") || "", /packed-agent-1\.0\.0\.apkg/);
  const exportedApkg = Buffer.from(await packedExport.arrayBuffer());
  assert.equal(exportedApkg.equals(storedApkg), true);
  assert.equal(exportedApkg.includes(Buffer.from("TOP_SECRET_SKILL_CONTENT")), false);
  const packedPkg = await jsonRequest(`${base}/api/v1/packages/packed-agent`, { headers: authHeaders });
  assert.equal(packedPkg.body.package.packageType, "apkg");
  assert.equal(packedPkg.body.package.encrypted, true);
  assert.equal(packedPkg.body.package.description, "Encrypted package description");
  const mcpExport = await callTool(client, "agenthub_export_bundle", { name: "packed-agent" });
  assert.equal(mcpExport.raw.isError, undefined, JSON.stringify(mcpExport.json));
  assert.equal(mcpExport.json.packageType, "apkg");
  assert.equal(mcpExport.json.encrypted, true);
  assert.match(mcpExport.json.filename, /\.apkg$/);
  assert.equal(Buffer.from(mcpExport.json.base64, "base64").equals(storedApkg), true);

  // Multi-export bundles the .apkg, never plaintext contents.
  const multiExport = await fetch(`${base}/api/v1/exports`, {
    method: "POST",
    headers: { Authorization: "Bearer service-token-123", "Content-Type": "application/json" },
    body: JSON.stringify({ items: [{ name: "packed-agent", version: "1.0.0" }] }),
  });
  assert.equal(multiExport.status, 200);
  const multiZip = await JSZip.loadAsync(await multiExport.arrayBuffer());
  assert.ok(multiZip.file("packed-agent/1.0.0/packed-agent-1.0.0.apkg"));
  assert.equal(multiZip.file("packed-agent/1.0.0/.pi/bundle.json"), null);

  // Direct .apkg upload: preview auto-detects apkg and header metadata; version cannot be changed.
  const directBytes = buildApkgBytes({
    name: "direct-apkg",
    title: "Direct APKG",
    description: "Already encrypted",
    version: "1.0.0",
    channel: "stable",
    license: { maxImports: 3 },
    marker: "DIRECT_CIPHERTEXT_ONLY",
  });
  const directShare = `${share.url}/api/share/direct-apkg-1234567890`;
  shareFiles.set("direct-apkg-1234567890", { body: directBytes, contentType: "application/octet-stream" });
  const previewDirect = await callTool(client, "agenthub_preview_publish", { shareUrl: directShare, filename: "direct-apkg.apkg" });
  assert.equal(previewDirect.raw.isError, undefined, JSON.stringify(previewDirect.json));
  assert.equal(previewDirect.json.packageType, "apkg");
  assert.equal(previewDirect.json.apkg.mode, "uploaded");
  assert.equal(previewDirect.json.apkg.license.maxImports, 3);
  const lockedVersion = await callTool(client, "agenthub_publish_package", {
    importId: previewDirect.json.import.id,
    version: "9.9.9",
  });
  assert.equal(lockedVersion.raw.isError, true);
  assert.equal(lockedVersion.json.code, "version_locked");
  const publishDirect = await callTool(client, "agenthub_publish_package", {
    importId: previewDirect.json.import.id,
    title: "Direct APKG Display",
  });
  assert.equal(publishDirect.raw.isError, undefined, JSON.stringify(publishDirect.json));
  assert.equal(publishDirect.json.version.packageType, "apkg");
  assert.equal(publishDirect.json.version.apkgMeta.mode, "uploaded");
  assert.equal(publishDirect.json.package.title, "Direct APKG Display");
  const directExport = await fetch(`${base}/api/v1/packages/direct-apkg/versions/1.0.0/export`, { headers: authHeaders });
  assert.equal(directExport.status, 200);
  assert.equal(Buffer.from(await directExport.arrayBuffer()).equals(directBytes), true);

  // Package type is fixed once versions exist: plain new version of APKG package is rejected.
  const mismatchShare = `${share.url}/api/share/mismatch-1234567890`;
  const mismatchZip = await pluginZip("packed-agent", "2.0.0");
  shareFiles.set("mismatch-1234567890", { body: mismatchZip, contentType: "application/zip" });
  const previewMismatch = await callTool(client, "agenthub_preview_publish", {
    shareUrl: mismatchShare,
    filename: "packed-agent-2.zip",
    packageType: "plain",
  });
  assert.equal(previewMismatch.raw.isError, undefined, JSON.stringify(previewMismatch.json));
  assert.equal(previewMismatch.json.canPublish, false);
  assert.equal(previewMismatch.json.typeConflict.existingType, "apkg");
  const publishMismatch = await callTool(client, "agenthub_publish_package", { importId: previewMismatch.json.import.id });
  assert.equal(publishMismatch.raw.isError, true);
  assert.equal(publishMismatch.json.code, "package_type_mismatch");

  // Platform API key can authenticate MCP calls too (single provider shorthand here).
  const platformKeyClient = await connectMcp(base, "sk_alice_platform");
  const platformWhoami = await callTool(platformKeyClient, "agenthub_whoami");
  assert.equal(platformWhoami.json.user.username, "alice");
  await platformKeyClient.close().catch(() => {});
});
