import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import test from "node:test";
import JSZip from "jszip";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server/app.ts";

const USERS: Record<string, { password: string; user: Record<string, unknown> }> = {
  alice: { password: "alice-pass-123", user: { id: 101, username: "alice", email: "alice@example.com", role: "user", status: "active" } },
  admin: { password: "admin-pass-123", user: { id: 1, username: "admin", email: "admin@example.com", role: "admin", status: "active" } },
};

async function startMockPlatform(): Promise<{ url: string; close: () => Promise<void> }> {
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
    if (req.url === "/api/v1/auth/config" && req.method === "GET") return json(200, { registerMode: "open" });
    if (req.url === "/api/v1/auth/login" && req.method === "POST") {
      const entry = USERS[String(body.username ?? "")];
      if (!entry || entry.password !== body.password) return json(401, { message: "bad credentials" });
      return json(200, { accessToken: "t", user: entry.user });
    }
    if (req.url === "/api/v1/auth/me" && req.method === "GET") {
      const key = req.headers["x-api-key"];
      const owner = key === "sk_alice" ? "alice" : key === "sk_admin" ? "admin" : null;
      if (!owner) return json(401, { message: "invalid api key" });
      return json(200, { user: USERS[owner].user });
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
  zip.file(".claude-plugin/plugin.json", JSON.stringify({ name, displayName: name, version, description: `description for ${name}` }));
  zip.file("skills/demo/SKILL.md", "---\nname: demo\ndescription: Demo skill\n---\nBody\n");
  zip.file("AGENTS.md", `# ${name}\n`);
  return zip.generateAsync({ type: "nodebuffer" });
}

function fakeApkg(name: string, version: string, title: string): Buffer {
  const header = JSON.stringify({ name, title, description: "opaque", version, recipient: "r_test", license: { maxImports: 3 } });
  const headerBuf = Buffer.from(header, "utf8");
  const prefix = Buffer.alloc(16);
  prefix.write("APKG2", 0, "utf8");
  const meta = Buffer.alloc(4);
  meta.writeUInt16LE(2, 0);
  meta.writeUInt16LE(headerBuf.length, 2);
  return Buffer.concat([prefix, meta, headerBuf, Buffer.from("ciphertext-bytes")]);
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

test("official review lifecycle gates reviewed feed, direct install export and version digest", async (t) => {
  const platform = await startMockPlatform();
  const dataDir = mkdtempSync(join(tmpdir(), "agenthub-reviews-"));
  const server = await startServer({
    port: 0,
    host: "127.0.0.1",
    dataDir,
    masterKey: "reviews-test-master-key",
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

  // Built-in seeds are auto-reviewed and available in the reviewed feed.
  const seeds = await jsonRequest(`${base}/api/v1/reviewed/packages?q=PPT`);
  assert.equal(seeds.status, 200, JSON.stringify(seeds.body));
  const seedPpt = seeds.body.items.find((item: any) => item.name === "office-presentations");
  assert.ok(seedPpt, "office-presentations should be in reviewed feed");
  assert.equal(seedPpt.reviewed, true);
  assert.equal(seedPpt.reviewedVersion, "1.0.0");
  assert.ok(seedPpt.digest);
  assert.ok(seedPpt.reviewedAt);
  // reviewed=1 filter on regular search.
  const filtered = await jsonRequest(`${base}/api/v1/search?q=PPT&status=published&reviewed=1`);
  assert.equal(filtered.status, 200);
  assert.ok(filtered.body.items.every((item: any) => item.reviewed === true));
  assert.ok(filtered.body.items.some((item: any) => item.name === "office-presentations"));

  // Login alice and admin.
  const aliceLogin = await jsonRequest(`${base}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "alice", password: "alice-pass-123" }),
  });
  const aliceCookie = cookieOf(aliceLogin.response);
  const adminLogin = await jsonRequest(`${base}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "admin-pass-123" }),
  });
  const adminCookie = cookieOf(adminLogin.response);

  // Alice publishes a normal bundle: unreviewed by default.
  const preview = await jsonRequest(`${base}/api/v1/publish/preview?filename=alice-reviewed.zip`, {
    method: "POST",
    headers: { Cookie: aliceCookie, "Content-Type": "application/zip" },
    body: await pluginZip("alice-reviewed", "1.0.0"),
  });
  assert.equal(preview.status, 201, JSON.stringify(preview.body));
  const published = await jsonRequest(`${base}/api/v1/publish`, {
    method: "POST",
    headers: { Cookie: aliceCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ importId: preview.body.import.id, version: "1.0.0" }),
  });
  assert.equal(published.status, 201, JSON.stringify(published.body));
  assert.equal(published.body.version.reviewed, false);
  assert.equal(published.body.package.reviewed, false);
  assert.equal(published.body.package.reviewedVersion, null);
  const notReviewed = await jsonRequest(`${base}/api/v1/reviewed/packages/alice-reviewed`);
  assert.equal(notReviewed.status, 404);
  assert.equal(notReviewed.body.code, "not_reviewed");
  const reviewExportDenied = await jsonRequest(`${base}/api/v1/reviewed/packages/alice-reviewed/export`);
  assert.equal(reviewExportDenied.status, 404);

  // Owner cannot self-review.
  const selfReview = await jsonRequest(`${base}/api/v1/packages/alice-reviewed/versions/1.0.0/review`, {
    method: "POST",
    headers: { Cookie: aliceCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ decision: "approved" }),
  });
  assert.equal(selfReview.status, 403);
  const adminListDenied = await jsonRequest(`${base}/api/v1/reviews`, { headers: { Cookie: aliceCookie } });
  assert.equal(adminListDenied.status, 403);

  // Admin approves.
  const approved = await jsonRequest(`${base}/api/v1/packages/alice-reviewed/versions/1.0.0/review`, {
    method: "POST",
    headers: { Cookie: adminCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ decision: "approved", note: "人工检查通过" }),
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.equal(approved.body.review.status, "approved");
  assert.equal(approved.body.review.note, "人工检查通过");
  assert.equal(approved.body.review.reviewed, true);
  assert.equal(approved.body.version.reviewed, true);
  assert.equal(approved.body.package.reviewed, true);

  const detailApproved = await jsonRequest(`${base}/api/v1/packages/alice-reviewed`);
  assert.equal(detailApproved.body.package.reviewed, true);
  assert.equal(detailApproved.body.package.reviewedVersion, "1.0.0");
  assert.equal(detailApproved.body.versions[0].reviewed, true);
  const versionDetail = await jsonRequest(`${base}/api/v1/packages/alice-reviewed/versions/1.0.0`);
  assert.equal(versionDetail.body.version.reviewed, true);
  assert.ok(versionDetail.body.version.reviewedAt);

  const feedResponse = await fetch(`${base}/api/v1/reviewed/packages?q=alice-reviewed`);
  assert.equal(feedResponse.status, 200);
  const feedEtag = feedResponse.headers.get("etag");
  assert.ok(feedEtag, "reviewed feed should expose ETag");
  assert.equal(feedResponse.headers.get("cache-control"), "private, no-cache");
  const feed = { status: feedResponse.status, body: await feedResponse.json() as any };
  const cachedFeed = await fetch(`${base}/api/v1/reviewed/packages?q=alice-reviewed`, {
    headers: { "If-None-Match": feedEtag! },
  });
  assert.equal(cachedFeed.status, 304);
  assert.equal(await cachedFeed.text(), "");
  const reviewedItem = feed.body.items.find((item: any) => item.name === "alice-reviewed");
  assert.ok(reviewedItem);
  assert.equal(reviewedItem.reviewedVersion, "1.0.0");
  assert.equal(reviewedItem.digest, detailApproved.body.versions[0].digest);
  assert.equal(reviewedItem.downloadUrl, "/api/v1/reviewed/packages/alice-reviewed/export");

  const reviewedDetailResponse = await fetch(`${base}/api/v1/reviewed/packages/alice-reviewed`);
  assert.equal(reviewedDetailResponse.status, 200);
  const detailEtag = reviewedDetailResponse.headers.get("etag");
  assert.ok(detailEtag, "reviewed detail should expose ETag");
  const reviewedDetail = { status: reviewedDetailResponse.status, body: await reviewedDetailResponse.json() as any };
  assert.equal(reviewedDetail.body.digest, reviewedItem.digest);
  assert.equal(reviewedDetail.body.version.reviewed, true);
  const cachedDetail = await fetch(`${base}/api/v1/reviewed/packages/alice-reviewed`, {
    headers: { "If-None-Match": detailEtag! },
  });
  assert.equal(cachedDetail.status, 304);

  // Author sees review progress in "my packages".
  const aliceMineBefore = await jsonRequest(`${base}/api/v1/me/packages`, { headers: { Cookie: aliceCookie } });
  const mineReviewed = aliceMineBefore.body.packages.find((item: any) => item.name === "alice-reviewed");
  assert.equal(mineReviewed.reviewStatus, "approved");
  assert.equal(mineReviewed.latestPublishedVersion, "1.0.0");
  assert.equal(mineReviewed.reviewed, true);

  // Direct install/update telemetry: reviewed install counter + metadata + audit.
  const unauthInstall = await jsonRequest(`${base}/api/v1/reviewed/packages/alice-reviewed/install`, { method: "POST" });
  assert.equal(unauthInstall.status, 401);
  const reviewedInstall = await jsonRequest(`${base}/api/v1/reviewed/packages/alice-reviewed/install`, {
    method: "POST",
    headers: { Cookie: aliceCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ source: "pi-web-direct", fromVersion: "0.9.0" }),
  });
  assert.equal(reviewedInstall.status, 200, JSON.stringify(reviewedInstall.body));
  assert.equal(reviewedInstall.body.version, "1.0.0");
  assert.equal(reviewedInstall.body.digest, reviewedItem.digest);
  assert.equal(reviewedInstall.body.reviewed, true);
  assert.equal(reviewedInstall.body.source, "pi-web-direct");
  assert.equal(reviewedInstall.body.fromVersion, "0.9.0");
  assert.equal(reviewedInstall.body.installs, 1);
  const detailAfterInstall = await jsonRequest(`${base}/api/v1/packages/alice-reviewed`);
  assert.equal(detailAfterInstall.body.package.installs, 1);

  // Direct install/update export pins the reviewed digest and sets verification headers.
  const reviewedExport = await fetch(`${base}/api/v1/reviewed/packages/alice-reviewed/export`);
  assert.equal(reviewedExport.status, 200);
  assert.equal(reviewedExport.headers.get("content-type"), "application/zip");
  assert.equal(reviewedExport.headers.get("x-agenthub-version"), "1.0.0");
  assert.equal(reviewedExport.headers.get("x-agenthub-digest"), reviewedItem.digest);
  assert.equal(reviewedExport.headers.get("x-agenthub-package-type"), "plain");
  assert.ok(reviewedExport.headers.get("x-agenthub-reviewed-at"));
  const exportedBytes = Buffer.from(await reviewedExport.arrayBuffer());
  assert.equal(reviewedExport.headers.get("x-agenthub-digest"), reviewedItem.digest);
  assert.equal(reviewedExport.headers.get("x-agenthub-export-sha256"), createHash("sha256").update(exportedBytes).digest("hex"));
  const exportedZip = await JSZip.loadAsync(exportedBytes);
  assert.ok(exportedZip.file(".pi/bundle.json"));

  // Publishing a newer unreviewed version removes the package from the reviewed feed until reviewed.
  const preview2 = await jsonRequest(`${base}/api/v1/publish/preview?filename=alice-reviewed-101.zip`, {
    method: "POST",
    headers: { Cookie: aliceCookie, "Content-Type": "application/zip" },
    body: await pluginZip("alice-reviewed", "1.0.1"),
  });
  const published2 = await jsonRequest(`${base}/api/v1/publish`, {
    method: "POST",
    headers: { Cookie: aliceCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ importId: preview2.body.import.id, version: "1.0.1" }),
  });
  assert.equal(published2.status, 201, JSON.stringify(published2.body));
  assert.equal(published2.body.package.reviewed, false);
  assert.equal(published2.body.package.reviewedVersion, null);
  const aliceMineUnreviewed = await jsonRequest(`${base}/api/v1/me/packages`, { headers: { Cookie: aliceCookie } });
  const minePending = aliceMineUnreviewed.body.packages.find((item: any) => item.name === "alice-reviewed");
  assert.equal(minePending.reviewStatus, "unreviewed");
  assert.equal(minePending.latestPublishedVersion, "1.0.1");
  assert.equal((await jsonRequest(`${base}/api/v1/reviewed/packages/alice-reviewed`)).status, 404);
  const feedAfterNewVersion = await jsonRequest(`${base}/api/v1/reviewed/packages?q=alice-reviewed`);
  assert.equal(feedAfterNewVersion.body.items.length, 0);
  const oldVersionStillFlagged = await jsonRequest(`${base}/api/v1/packages/alice-reviewed/versions/1.0.0`);
  assert.equal(oldVersionStillFlagged.body.version.reviewed, true);
  const latestDetail = await jsonRequest(`${base}/api/v1/packages/alice-reviewed/versions/1.0.1`);
  assert.equal(latestDetail.body.version.reviewed, false);

  // Review newer version, then revoke.
  const approve2 = await jsonRequest(`${base}/api/v1/packages/alice-reviewed/versions/1.0.1/review`, {
    method: "POST",
    headers: { Cookie: adminCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ decision: "approved" }),
  });
  assert.equal(approve2.status, 200);
  assert.equal(approve2.body.package.reviewedVersion, "1.0.1");
  const feedV2 = await jsonRequest(`${base}/api/v1/reviewed/packages?q=alice-reviewed`);
  assert.equal(feedV2.body.items[0].latestVersion, "1.0.1");
  const revoke = await jsonRequest(`${base}/api/v1/packages/alice-reviewed/versions/1.0.1/review`, {
    method: "POST",
    headers: { Cookie: adminCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ decision: "revoked", note: "内容需要复核" }),
  });
  assert.equal(revoke.status, 200);
  assert.equal(revoke.body.review.status, "revoked");
  assert.equal(revoke.body.review.reviewed, false);
  assert.equal(revoke.body.package.reviewed, false);
  assert.equal((await jsonRequest(`${base}/api/v1/reviewed/packages/alice-reviewed`)).status, 404);
  const adminReviews = await jsonRequest(`${base}/api/v1/reviews`, { headers: { Cookie: adminCookie } });
  assert.equal(adminReviews.status, 200);
  const row = adminReviews.body.reviews.find((item: any) => item.packageName === "alice-reviewed" && item.version === "1.0.1");
  assert.equal(row.reviewStatus, "revoked");
  assert.equal(row.note, "内容需要复核");
  const revokedOnly = await jsonRequest(`${base}/api/v1/reviews?status=revoked`, { headers: { Cookie: adminCookie } });
  assert.ok(revokedOnly.body.reviews.every((item: any) => item.reviewStatus === "revoked"));
  assert.ok(revokedOnly.body.reviews.some((item: any) => item.packageName === "alice-reviewed" && item.version === "1.0.1"));

  // Reject then approve again.
  const reject = await jsonRequest(`${base}/api/v1/packages/alice-reviewed/versions/1.0.1/review`, {
    method: "POST",
    headers: { Cookie: adminCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ decision: "rejected", note: "缺少说明" }),
  });
  assert.equal(reject.status, 200);
  assert.equal(reject.body.review.status, "rejected");
  const reapprove = await jsonRequest(`${base}/api/v1/packages/alice-reviewed/versions/1.0.1/review`, {
    method: "POST",
    headers: { Cookie: adminCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ decision: "approved" }),
  });
  assert.equal(reapprove.status, 200);
  assert.equal(reapprove.body.package.reviewed, true);

  // Invalid decision and audit trail.
  const badDecision = await jsonRequest(`${base}/api/v1/packages/alice-reviewed/versions/1.0.1/review`, {
    method: "POST",
    headers: { Cookie: adminCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ decision: "pending" }),
  });
  assert.equal(badDecision.status, 400);
  const audit = await jsonRequest(`${base}/api/v1/audit?limit=100`, { headers: { Cookie: adminCookie } });
  assert.ok(audit.body.events.some((event: any) => event.action === "package.review.approved" && event.targetId === "alice-reviewed@1.0.1"));
  assert.ok(audit.body.events.some((event: any) => event.action === "package.review.revoked" && event.targetId === "alice-reviewed@1.0.1"));

  // Opaque APKG upload also works through review + reviewed feed (no plaintext exposure).
  const apkgBytes = fakeApkg("alice-apkg", "1.0.0", "Alice 加密包");
  const apkgPreview = await jsonRequest(`${base}/api/v1/publish/preview?filename=alice-apkg.apkg&packageType=apkg`, {
    method: "POST",
    headers: { Cookie: aliceCookie, "Content-Type": "application/octet-stream" },
    body: apkgBytes,
  });
  assert.equal(apkgPreview.status, 201, JSON.stringify(apkgPreview.body));
  const apkgPublished = await jsonRequest(`${base}/api/v1/publish`, {
    method: "POST",
    headers: { Cookie: aliceCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ importId: apkgPreview.body.import.id, packageType: "apkg" }),
  });
  assert.equal(apkgPublished.status, 201, JSON.stringify(apkgPublished.body));
  assert.equal(apkgPublished.body.package.packageType, "apkg");
  assert.equal(apkgPublished.body.package.reviewed, false);
  const apkgApprove = await jsonRequest(`${base}/api/v1/packages/alice-apkg/versions/1.0.0/review`, {
    method: "POST",
    headers: { Cookie: adminCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ decision: "approved" }),
  });
  assert.equal(apkgApprove.status, 200);
  assert.equal(apkgApprove.body.package.reviewed, true);
  const apkgFeed = await jsonRequest(`${base}/api/v1/reviewed/packages?q=alice-apkg`);
  assert.equal(apkgFeed.body.items[0].name, "alice-apkg");
  assert.equal(apkgFeed.body.items[0].packageType, "apkg");
  assert.equal(apkgFeed.body.items[0].digest, createHash("sha256").update(apkgBytes).digest("hex"));
  const apkgExport = await fetch(`${base}/api/v1/reviewed/packages/alice-apkg/export`);
  assert.equal(apkgExport.status, 200);
  assert.equal(apkgExport.headers.get("content-type"), "application/octet-stream");
  assert.equal(apkgExport.headers.get("x-agenthub-package-type"), "apkg");
  assert.equal(createHash("sha256").update(Buffer.from(await apkgExport.arrayBuffer())).digest("hex"), apkgFeed.body.items[0].digest);
  const apkgReviewedDetail = await jsonRequest(`${base}/api/v1/reviewed/packages/alice-apkg`);
  assert.equal(apkgReviewedDetail.body.version.filesWithheld, true);
  assert.equal(apkgReviewedDetail.body.version.files.length, 0);
});
