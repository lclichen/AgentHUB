import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import test from "node:test";
import JSZip from "jszip";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server/app.ts";

const USERS: Record<string, { password: string; user: Record<string, unknown> }> = {
  alice: {
    password: "alice-pass-123",
    user: { id: 101, username: "alice", email: "alice@example.com", role: "user", status: "active" },
  },
  bob: {
    password: "bob-pass-123",
    user: { id: 102, username: "bob", email: null, role: "user", status: "active" },
  },
  admin: {
    password: "admin-pass-123",
    user: { id: 1, username: "admin", email: "admin@example.com", role: "admin", status: "active" },
  },
};

async function startMockPlatform(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const raw = Buffer.concat(chunks).toString("utf8");
    let body: Record<string, unknown> = {};
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {
      body = {};
    }
    const json = (status: number, value: unknown): void => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.url === "/api/v1/auth/config" && req.method === "GET") {
      json(200, { registerMode: "open", oidc: { enabled: false, label: "OIDC" } });
      return;
    }
    if (req.url === "/api/v1/auth/login" && req.method === "POST") {
      const entry = USERS[String(body.username ?? "")];
      if (!entry || entry.password !== body.password) {
        json(401, { code: "INVALID_CREDENTIALS", message: "用户名或密码错误" });
        return;
      }
      json(200, {
        accessToken: "platform-access-token",
        refreshToken: "platform-refresh-token",
        expiresIn: 3600,
        user: entry.user,
      });
      return;
    }
    if (req.url === "/api/v1/auth/me" && req.method === "GET") {
      const key = req.headers["x-api-key"];
      const owner =
        key === "sk_alice" ? "alice" : key === "sk_bob" ? "bob" : key === "sk_admin" ? "admin" : null;
      if (!owner) {
        json(401, { message: "invalid api key" });
        return;
      }
      json(200, { user: USERS[owner].user });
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
  zip.file(
    ".claude-plugin/plugin.json",
    JSON.stringify({ name, displayName: name, version, description: `description for ${name}` }),
  );
  zip.file("skills/demo/SKILL.md", "---\nname: demo\ndescription: Demo skill\n---\nBody\n");
  zip.file("AGENTS.md", `# ${name}\n`);
  return zip.generateAsync({ type: "nodebuffer" });
}

function cookieOf(response: Response): string {
  const setCookie = response.headers.get("set-cookie") || "";
  return setCookie.split(";")[0] || "";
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

test("platform login, publishing, ownership, likes, installs, and downloads work end to end", async (t) => {
  const platform = await startMockPlatform();
  const dataDir = mkdtempSync(join(tmpdir(), "agenthub-auth-"));
  const server = await startServer({
    port: 0,
    host: "127.0.0.1",
    dataDir,
    masterKey: "auth-test-master-key",
    platformUrl: platform.url,
    platformPublicUrl: "http://platform.local",
    seedBuiltins: true,
  });
  t.after(async () => {
    await server.close();
    rmSync(dataDir, { recursive: true, force: true });
    await platform.close();
  });
  const base = server.url;

  const config = await jsonRequest(`${base}/api/v1/auth/config`);
  assert.equal(config.status, 200);
  assert.equal(config.body.platformConfigured, true);
  assert.equal(config.body.registerMode, "open");
  assert.equal(config.body.platformPublicUrl, "http://platform.local");

  const anonymousMe = await jsonRequest(`${base}/api/v1/auth/me`);
  assert.equal(anonymousMe.body.authenticated, false);

  const anonImports = await jsonRequest(`${base}/api/v1/imports`);
  assert.equal(anonImports.status, 401);

  const badLogin = await jsonRequest(`${base}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "alice", password: "wrong" }),
  });
  assert.equal(badLogin.status, 401);

  const aliceLogin = await jsonRequest(`${base}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "alice", password: "alice-pass-123" }),
  });
  assert.equal(aliceLogin.status, 200);
  assert.equal(aliceLogin.body.user.username, "alice");
  const aliceCookie = cookieOf(aliceLogin.response);
  assert.match(aliceCookie, /^agenthub_sid=/);

  const aliceMe = await jsonRequest(`${base}/api/v1/auth/me`, { headers: { Cookie: aliceCookie } });
  assert.equal(aliceMe.body.authenticated, true);
  assert.equal(aliceMe.body.user.username, "alice");
  assert.equal(aliceMe.body.user.role, "user");

  // Platform API-key exchange (BFF/SSO bridge): verify the key via platform /auth/me and issue a session.
  const badExchange = await jsonRequest(`${base}/api/v1/auth/exchange`, {
    method: "POST",
    headers: { "X-Platform-API-Key": "sk_wrong" },
  });
  assert.equal(badExchange.status, 401);
  const bobExchange = await jsonRequest(`${base}/api/v1/auth/exchange`, {
    method: "POST",
    headers: { "X-Platform-API-Key": "sk_bob" },
  });
  assert.equal(bobExchange.status, 200, JSON.stringify(bobExchange.body));
  assert.equal(bobExchange.body.user.username, "bob");
  assert.equal(bobExchange.body.user.role, "user");
  const bobExchangeCookie = cookieOf(bobExchange.response);
  const bobExchangeMe = await jsonRequest(`${base}/api/v1/auth/me`, { headers: { Cookie: bobExchangeCookie } });
  assert.equal(bobExchangeMe.body.authenticated, true);
  assert.equal(bobExchangeMe.body.user.username, "bob");

  const forbiddenAdmin = await jsonRequest(`${base}/api/v1/imports`, { headers: { Cookie: aliceCookie } });
  assert.equal(forbiddenAdmin.status, 403);

  // Public catalog includes built-in metadata and search filters.
  const search = await jsonRequest(`${base}/api/v1/search?q=PPT&category=office&sort=downloads`);
  assert.equal(search.status, 200);
  assert.equal(search.body.items[0].name, "office-presentations");
  assert.equal(search.body.items[0].icon, "📽️");
  assert.equal(search.body.items[0].official, true);
  assert.equal(search.body.items[0].category, "office");
  const categories = await jsonRequest(`${base}/api/v1/categories`);
  assert.equal(categories.status, 200);
  assert.ok(categories.body.categories.some((item: any) => item.id === "office" && item.count >= 3));

  // Alice previews and publishes a bundle.
  const preview = await jsonRequest(`${base}/api/v1/publish/preview?filename=alice-demo.zip`, {
    method: "POST",
    headers: { Cookie: aliceCookie, "Content-Type": "application/zip" },
    body: await pluginZip("alice-demo"),
  });
  assert.equal(preview.status, 201, JSON.stringify(preview.body));
  assert.equal(preview.body.validation.ok, true);
  assert.equal(preview.body.draft.name, "alice-demo");
  assert.equal(preview.body.canPublish, true);
  const importId = preview.body.import.id;

  const published = await jsonRequest(`${base}/api/v1/publish`, {
    method: "POST",
    headers: { Cookie: aliceCookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      importId,
      title: "Alice 的演示助手",
      description: "从大纲生成汇报 PPT",
      category: "office",
      tags: "ppt, 演示文稿, alice",
      icon: "🎬",
      version: "1.0.0",
    }),
  });
  assert.equal(published.status, 201, JSON.stringify(published.body));
  assert.equal(published.body.version.packageName, "alice-demo");
  assert.equal(published.body.version.status, "published");
  assert.equal(published.body.package.title, "Alice 的演示助手");
  assert.equal(published.body.package.ownerName, "alice");
  assert.equal(published.body.package.icon, "🎬");
  assert.equal(published.body.package.category, "office");

  const detail = await jsonRequest(`${base}/api/v1/packages/alice-demo`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.package.title, "Alice 的演示助手");
  assert.equal(detail.body.package.official, false);
  assert.equal(detail.body.versions.length, 1);

  // Alice publishes a new version of her own package.
  const preview2 = await jsonRequest(`${base}/api/v1/publish/preview?filename=alice-demo-101.zip`, {
    method: "POST",
    headers: { Cookie: aliceCookie, "Content-Type": "application/zip" },
    body: await pluginZip("alice-demo", "1.0.1"),
  });
  assert.equal(preview2.status, 201);
  assert.equal(preview2.body.existingPackage.canPublishNewVersion, true);
  const published2 = await jsonRequest(`${base}/api/v1/publish`, {
    method: "POST",
    headers: { Cookie: aliceCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ importId: preview2.body.import.id, title: "Alice 的演示助手", version: "1.0.1" }),
  });
  assert.equal(published2.status, 201, JSON.stringify(published2.body));
  assert.equal((await jsonRequest(`${base}/api/v1/packages/alice-demo`)).body.versions.length, 2);

  // Bob cannot take Alice's package name; he can like/install it.
  const bobLogin = await jsonRequest(`${base}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "bob", password: "bob-pass-123" }),
  });
  const bobCookie = cookieOf(bobLogin.response);
  const previewBob = await jsonRequest(`${base}/api/v1/publish/preview?filename=bob.zip`, {
    method: "POST",
    headers: { Cookie: bobCookie, "Content-Type": "application/zip" },
    body: await pluginZip("alice-demo", "9.9.9"),
  });
  assert.equal(previewBob.body.existingPackage.canPublishNewVersion, false);
  const publishBob = await jsonRequest(`${base}/api/v1/publish`, {
    method: "POST",
    headers: { Cookie: bobCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ importId: previewBob.body.import.id, title: "Hijack", version: "9.9.9" }),
  });
  assert.equal(publishBob.status, 403);
  assert.equal(publishBob.body.code, "package_name_taken");

  // Official name is also protected.
  const previewOfficial = await jsonRequest(`${base}/api/v1/publish/preview?filename=official.zip`, {
    method: "POST",
    headers: { Cookie: bobCookie, "Content-Type": "application/zip" },
    body: await pluginZip("office-presentations", "2.0.0"),
  });
  const publishOfficial = await jsonRequest(`${base}/api/v1/publish`, {
    method: "POST",
    headers: { Cookie: bobCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ importId: previewOfficial.body.import.id, version: "2.0.0" }),
  });
  assert.equal(publishOfficial.status, 403);
  assert.equal(publishOfficial.body.code, "package_name_reserved");

  const liked = await jsonRequest(`${base}/api/v1/packages/alice-demo/like`, {
    method: "POST",
    headers: { Cookie: bobCookie },
  });
  assert.equal(liked.status, 200);
  assert.equal(liked.body.liked, true);
  assert.equal(liked.body.likes, 1);
  const detailLiked = await jsonRequest(`${base}/api/v1/packages/alice-demo`, { headers: { Cookie: bobCookie } });
  assert.equal(detailLiked.body.package.liked, true);
  assert.equal(detailLiked.body.package.likes, 1);

  const bobMyLikes = await jsonRequest(`${base}/api/v1/me/likes`, { headers: { Cookie: bobCookie } });
  assert.equal(bobMyLikes.body.packages.length, 1);
  assert.equal(bobMyLikes.body.packages[0].name, "alice-demo");

  const metaDenied = await jsonRequest(`${base}/api/v1/packages/alice-demo/meta`, {
    method: "PATCH",
    headers: { Cookie: bobCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Hacked" }),
  });
  assert.equal(metaDenied.status, 403);

  const metaUpdated = await jsonRequest(`${base}/api/v1/packages/alice-demo/meta`, {
    method: "PATCH",
    headers: { Cookie: aliceCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Alice 演示助手（新版）", category: "content", icon: "✨" }),
  });
  assert.equal(metaUpdated.status, 200);
  assert.equal(metaUpdated.body.package.title, "Alice 演示助手（新版）");
  assert.equal(metaUpdated.body.package.category, "content");

  const install = await jsonRequest(`${base}/api/v1/packages/alice-demo/versions/1.0.1/install`, {
    method: "POST",
    headers: { Cookie: bobCookie },
  });
  assert.equal(install.status, 200);
  assert.equal(install.body.installs, 1);
  assert.ok(Array.isArray(install.body.steps));

  const download = await fetch(`${base}/api/v1/packages/alice-demo/versions/1.0.1/export`);
  assert.equal(download.status, 200);
  const detailAfter = await jsonRequest(`${base}/api/v1/packages/alice-demo`);
  assert.equal(detailAfter.body.package.downloads, 1);
  assert.equal(detailAfter.body.package.installs, 1);

  // Alice's personal list contains her package; Bob's does not.
  const aliceMine = await jsonRequest(`${base}/api/v1/me/packages`, { headers: { Cookie: aliceCookie } });
  assert.equal(aliceMine.body.packages.length, 1);
  assert.equal(aliceMine.body.packages[0].name, "alice-demo");
  const bobMine = await jsonRequest(`${base}/api/v1/me/packages`, { headers: { Cookie: bobCookie } });
  assert.equal(bobMine.body.packages.length, 0);

  // Admin can access management APIs and sees audit events.
  const adminLogin = await jsonRequest(`${base}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "admin-pass-123" }),
  });
  const adminCookie = cookieOf(adminLogin.response);
  const adminImports = await jsonRequest(`${base}/api/v1/imports`, { headers: { Cookie: adminCookie } });
  assert.equal(adminImports.status, 200);
  const audit = await jsonRequest(`${base}/api/v1/audit?limit=50`, { headers: { Cookie: adminCookie } });
  assert.equal(audit.status, 200);
  assert.ok(audit.body.events.some((event: any) => event.action === "package.published" && event.actor === "alice"));

  const logout = await jsonRequest(`${base}/api/v1/auth/logout`, {
    method: "POST",
    headers: { Cookie: bobCookie },
  });
  assert.equal(logout.status, 200);
  const afterLogout = await jsonRequest(`${base}/api/v1/auth/me`, { headers: { Cookie: bobCookie } });
  assert.equal(afterLogout.body.authenticated, false);
});
