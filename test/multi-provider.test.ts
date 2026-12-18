import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import test from "node:test";
import JSZip from "jszip";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server/app.ts";

interface MockUser {
  password: string;
  apiKey: string;
  user: Record<string, unknown>;
}

async function startMockPlatform(users: MockUser[]): Promise<{ url: string; close: () => Promise<void> }> {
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
    if (req.url === "/api/v1/auth/config" && req.method === "GET") {
      json(200, { registerMode: "open" });
      return;
    }
    if (req.url === "/api/v1/auth/login" && req.method === "POST") {
      const entry = users.find((candidate) => candidate.user.username === body.username);
      if (!entry || entry.password !== body.password) {
        json(401, { message: "用户名或密码错误" });
        return;
      }
      json(200, { accessToken: "platform-token", user: entry.user });
      return;
    }
    if (req.url === "/api/v1/auth/me" && req.method === "GET") {
      const key = req.headers["x-api-key"];
      const entry = users.find((candidate) => candidate.apiKey === key);
      if (!entry) {
        json(401, { message: "invalid api key" });
        return;
      }
      json(200, { user: entry.user });
      return;
    }
    if (req.url === "/api/v1/auth/logout" && req.method === "POST") {
      res.writeHead(204);
      res.end();
      return;
    }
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

async function pluginZip(name: string, version = "1.0.0"): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(".claude-plugin/plugin.json", JSON.stringify({ name, displayName: name, version, description: `desc ${name}` }));
  zip.file("skills/demo/SKILL.md", "---\nname: demo\ndescription: Demo skill\n---\nBody\n");
  zip.file("AGENTS.md", `# ${name}\n`);
  return zip.generateAsync({ type: "nodebuffer" });
}

function cookieOf(response: Response): string {
  return (response.headers.get("set-cookie") || "").split(";")[0] || "";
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

test("multiple independent identity platforms map to isolated canonical accounts, trust and linking", async (t) => {
  const platformA = await startMockPlatform([
    { password: "a-pass", apiKey: "sk_a_alice", user: { id: 101, username: "alice", email: "alice@a", role: "user", status: "active" } },
    { password: "a-admin", apiKey: "sk_a_admin", user: { id: 1, username: "root", email: "root@a", role: "admin", status: "active" } },
  ]);
  const platformB = await startMockPlatform([
    { password: "b-pass", apiKey: "sk_b_alice", user: { id: 101, username: "alice", email: "alice@b", role: "user", status: "active" } },
    { password: "b-admin", apiKey: "sk_b_admin", user: { id: 1, username: "root", email: "root@b", role: "admin", status: "active" } },
    { password: "b-carol", apiKey: "sk_b_carol", user: { id: 202, username: "carol", email: "carol@b", role: "user", status: "active" } },
  ]);
  const dataDir = mkdtempSync(join(tmpdir(), "agenthub-multiprovider-"));
  const server = await startServer({
    port: 0,
    host: "127.0.0.1",
    dataDir,
    masterKey: "multi-provider-master-key",
    seedBuiltins: false,
    authProviders: [
      { id: "platform-a", label: "平台 A", platformUrl: platformA.url, publicUrl: "http://a.local", trustedAdmins: true },
      { id: "platform-b", label: "平台 B", platformUrl: platformB.url, publicUrl: "http://b.local", trustedAdmins: false },
    ],
  });
  t.after(async () => {
    await server.close();
    rmSync(dataDir, { recursive: true, force: true });
    await platformA.close();
    await platformB.close();
  });
  const base = server.url;

  const config = await jsonRequest(`${base}/api/v1/auth/config`);
  assert.equal(config.status, 200);
  assert.equal(config.body.providers.length, 2);
  assert.equal(config.body.defaultProviderId, "platform-a");
  assert.equal(config.body.platformPublicUrl, "http://a.local");

  // With multiple providers, login/exchange must name the provider.
  const missingProvider = await jsonRequest(`${base}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "alice", password: "a-pass" }),
  });
  assert.equal(missingProvider.status, 400);
  assert.equal(missingProvider.body.code, "provider_required");

  const unknownProvider = await jsonRequest(`${base}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "alice", password: "a-pass", provider: "nope" }),
  });
  assert.equal(unknownProvider.status, 400);
  assert.equal(unknownProvider.body.code, "unknown_provider");

  const aliceA = await jsonRequest(`${base}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "alice", password: "a-pass", provider: "platform-a" }),
  });
  assert.equal(aliceA.status, 200, JSON.stringify(aliceA.body));
  assert.equal(aliceA.body.user.providerId, "platform-a");
  const aliceACookie = cookieOf(aliceA.response);

  // Same external numeric id 101 on platform B is a distinct canonical account.
  const aliceB = await jsonRequest(`${base}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "alice", password: "b-pass", provider: "platform-b" }),
  });
  assert.equal(aliceB.status, 200, JSON.stringify(aliceB.body));
  assert.equal(aliceB.body.user.providerId, "platform-b");
  const aliceBCookie = cookieOf(aliceB.response);
  assert.notEqual(aliceA.body.user.id, aliceB.body.user.id);

  // Alice@A publishes a package; Alice@B must not own or overwrite it.
  const previewA = await jsonRequest(`${base}/api/v1/publish/preview?filename=shared.zip`, {
    method: "POST",
    headers: { Cookie: aliceACookie, "Content-Type": "application/zip" },
    body: await pluginZip("shared-agent"),
  });
  assert.equal(previewA.status, 201, JSON.stringify(previewA.body));
  const publishedA = await jsonRequest(`${base}/api/v1/publish`, {
    method: "POST",
    headers: { Cookie: aliceACookie, "Content-Type": "application/json" },
    body: JSON.stringify({ importId: previewA.body.import.id }),
  });
  assert.equal(publishedA.status, 201, JSON.stringify(publishedA.body));
  assert.equal(publishedA.body.package.ownerName, "alice");

  const previewB = await jsonRequest(`${base}/api/v1/publish/preview?filename=shared-b.zip`, {
    method: "POST",
    headers: { Cookie: aliceBCookie, "Content-Type": "application/zip" },
    body: await pluginZip("shared-agent"),
  });
  assert.equal(previewB.status, 201);
  assert.equal(previewB.body.existingPackage.canPublishNewVersion, false);
  const publishB = await jsonRequest(`${base}/api/v1/publish`, {
    method: "POST",
    headers: { Cookie: aliceBCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ importId: previewB.body.import.id }),
  });
  assert.equal(publishB.status, 403);
  assert.equal(publishB.body.code, "package_name_taken");

  // Trusted platform admin is AgentHUB admin; untrusted platform admin is not.
  const adminA = await jsonRequest(`${base}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "root", password: "a-admin", provider: "platform-a" }),
  });
  assert.equal(adminA.status, 200);
  assert.equal(adminA.body.user.role, "admin");
  assert.equal(adminA.body.user.providerRole, "admin");
  const adminB = await jsonRequest(`${base}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "root", password: "b-admin", provider: "platform-b" }),
  });
  assert.equal(adminB.status, 200);
  assert.equal(adminB.body.user.role, "user");
  assert.equal(adminB.body.user.providerRole, "admin");
  const deniedImports = await jsonRequest(`${base}/api/v1/imports`, { headers: { Cookie: cookieOf(adminB.response) } });
  assert.equal(deniedImports.status, 403);

  // Identity linking: linking an identity already owned by another account conflicts.
  const conflict = await jsonRequest(`${base}/api/v1/auth/link`, {
    method: "POST",
    headers: { Cookie: aliceACookie, "Content-Type": "application/json" },
    body: JSON.stringify({ providerId: "platform-b", username: "alice", password: "b-pass" }),
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, "identity_conflict");

  // Linking carol@B attaches a second identity; logging in via B now resolves to Alice@A's canonical account.
  const linked = await jsonRequest(`${base}/api/v1/auth/link`, {
    method: "POST",
    headers: { Cookie: aliceACookie, "Content-Type": "application/json" },
    body: JSON.stringify({ providerId: "platform-b", username: "carol", password: "b-carol" }),
  });
  assert.equal(linked.status, 200, JSON.stringify(linked.body));
  assert.equal(linked.body.linked, "linked");
  assert.equal(linked.body.identities.length, 2);
  const carolB = await jsonRequest(`${base}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "carol", password: "b-carol", provider: "platform-b" }),
  });
  assert.equal(carolB.status, 200);
  assert.equal(carolB.body.user.id, aliceA.body.user.id);
  const carolCookie = cookieOf(carolB.response);
  const carolMine = await jsonRequest(`${base}/api/v1/me/packages`, { headers: { Cookie: carolCookie } });
  assert.ok(carolMine.body.packages.some((pkg: any) => pkg.name === "shared-agent"));

  const identities = await jsonRequest(`${base}/api/v1/auth/identities`, { headers: { Cookie: aliceACookie } });
  assert.equal(identities.status, 200);
  assert.deepEqual(identities.body.identities.map((item: any) => item.providerId).sort(), ["platform-a", "platform-b"]);

  const unlinked = await jsonRequest(`${base}/api/v1/auth/unlink`, {
    method: "POST",
    headers: { Cookie: aliceACookie, "Content-Type": "application/json" },
    body: JSON.stringify({ providerId: "platform-b" }),
  });
  assert.equal(unlinked.status, 200);
  assert.equal(unlinked.body.identities.length, 1);
  const lastUnlink = await jsonRequest(`${base}/api/v1/auth/unlink`, {
    method: "POST",
    headers: { Cookie: aliceACookie, "Content-Type": "application/json" },
    body: JSON.stringify({ providerId: "platform-a" }),
  });
  assert.equal(lastUnlink.status, 409);

  // Platform API-key exchange is provider-aware.
  const exchangeMissing = await jsonRequest(`${base}/api/v1/auth/exchange`, {
    method: "POST",
    headers: { "X-Platform-API-Key": "sk_b_alice" },
  });
  assert.equal(exchangeMissing.status, 400);
  assert.equal(exchangeMissing.body.code, "provider_required");
  const exchangeB = await jsonRequest(`${base}/api/v1/auth/exchange`, {
    method: "POST",
    headers: { "X-Platform-API-Key": "sk_b_alice", "X-Auth-Provider": "platform-b" },
  });
  assert.equal(exchangeB.status, 200, JSON.stringify(exchangeB.body));
  assert.equal(exchangeB.body.user.id, aliceB.body.user.id);

  // Personal access token authenticates user API calls and can be revoked.
  const createdToken = await jsonRequest(`${base}/api/v1/auth/tokens`, {
    method: "POST",
    headers: { Cookie: aliceACookie, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "mcp", expiresInDays: 30 }),
  });
  assert.equal(createdToken.status, 201, JSON.stringify(createdToken.body));
  assert.match(createdToken.body.token, /^ahub_/);
  assert.equal(JSON.stringify(createdToken.body.accessToken).includes(createdToken.body.token), false);
  const meWithToken = await jsonRequest(`${base}/api/v1/auth/me`, {
    headers: { Authorization: `Bearer ${createdToken.body.token}` },
  });
  assert.equal(meWithToken.body.authenticated, true);
  assert.equal(meWithToken.body.user.id, aliceA.body.user.id);
  const mineWithToken = await jsonRequest(`${base}/api/v1/me/packages`, {
    headers: { Authorization: `Bearer ${createdToken.body.token}` },
  });
  assert.equal(mineWithToken.status, 200);
  assert.equal(mineWithToken.body.packages.length, 1);
  const listTokens = await jsonRequest(`${base}/api/v1/auth/tokens`, { headers: { Cookie: aliceACookie } });
  assert.equal(listTokens.body.tokens.length, 1);
  assert.equal(JSON.stringify(listTokens.body).includes(createdToken.body.token), false);
  const revoked = await jsonRequest(`${base}/api/v1/auth/tokens/${createdToken.body.accessToken.id}`, {
    method: "DELETE",
    headers: { Cookie: aliceACookie },
  });
  assert.equal(revoked.status, 200);
  const afterRevoke = await jsonRequest(`${base}/api/v1/auth/me`, {
    headers: { Authorization: `Bearer ${createdToken.body.token}` },
  });
  assert.equal(afterRevoke.body.authenticated, false);
});
