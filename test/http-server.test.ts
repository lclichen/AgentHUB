import assert from "node:assert/strict";
import test from "node:test";
import JSZip from "jszip";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server/app.ts";
import { FakeConnector } from "../src/connectors/fake.ts";

async function pluginZip(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    ".claude-plugin/plugin.json",
    JSON.stringify({ name: "http-plugin", displayName: "HTTP Plugin", version: "1.0.0", description: "HTTP test" }),
  );
  zip.file("skills/demo/SKILL.md", "---\nname: demo\ndescription: Demo skill\n---\nBody\n");
  zip.file("AGENTS.md", "# rules\n");
  return zip.generateAsync({ type: "nodebuffer" });
}

async function jsonRequest(url: string, init: RequestInit = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(url, init);
  const text = await response.text();
  let body: any;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body };
}

test("HTTP server exposes import, package, connection, run, SSE and export APIs", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "agenthub-http-"));
  const server = await startServer({
    port: 0,
    host: "127.0.0.1",
    dataDir,
    masterKey: "http-test-master-key",
    allowedImportRoots: [dataDir],
    allowFakeConnector: true,
    authDisabled: true,
    connectorFactory: (config) => new FakeConnector({ config }),
  });
  t.after(async () => {
    await server.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const base = server.url;

  const health = await jsonRequest(`${base}/health`);
  assert.equal(health.status, 200);
  assert.equal(health.body.status, "ok");

  const home = await fetch(`${base}/`);
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /AgentHUB/);
  const appJs = await fetch(`${base}/app.js`);
  assert.equal(appJs.status, 200);
  assert.match(await appJs.text(), /loadPackages/);

  const conn = await jsonRequest(`${base}/api/v1/connections`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "HTTP fake",
      kind: "fake",
      baseUrl: "http://127.0.0.1:9999",
      apiKey: "sk_http_secret",
      defaultProjectId: "proj-1",
    }),
  });
  assert.equal(conn.status, 201, JSON.stringify(conn.body));
  assert.equal(conn.body.hasKey, true);
  assert.equal(JSON.stringify(conn.body).includes("sk_http_secret"), false);
  const connectionId = conn.body.id;
  const tested = await jsonRequest(`${base}/api/v1/connections/${connectionId}/test`, { method: "POST" });
  assert.equal(tested.status, 200);
  assert.equal(tested.body.ok, true);

  const imported = await jsonRequest(`${base}/api/v1/imports?filename=http-plugin.zip`, {
    method: "POST",
    headers: { "Content-Type": "application/zip" },
    body: await pluginZip(),
  });
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  assert.equal(imported.body.validation.ok, true);
  const importId = imported.body.import.id;
  const applied = await jsonRequest(`${base}/api/v1/imports/${importId}/apply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ publish: true }),
  });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.version.status, "published");

  const packages = await jsonRequest(`${base}/api/v1/packages?q=http-plugin`);
  assert.equal(packages.status, 200);
  assert.equal(packages.body.packages.length, 1);
  assert.equal(packages.body.packages[0].name, "http-plugin");

  const detail = await jsonRequest(`${base}/api/v1/packages/http-plugin/versions/1.0.0`);
  assert.equal(detail.status, 200);
  assert.ok(detail.body.files.includes(".pi/skills/demo/SKILL.md"));
  const file = await jsonRequest(`${base}/api/v1/packages/http-plugin/versions/1.0.0/files/.pi/skills/demo/SKILL.md`);
  assert.equal(file.status, 200);
  assert.match(file.body.content, /Demo skill/);
  const validated = await jsonRequest(`${base}/api/v1/packages/http-plugin/versions/1.0.0/validate`, { method: "POST" });
  assert.equal(validated.status, 200);
  assert.equal(validated.body.ok, true);

  const exportRes = await fetch(`${base}/api/v1/packages/http-plugin/versions/1.0.0/export`);
  assert.equal(exportRes.status, 200);
  assert.equal(exportRes.headers.get("content-type"), "application/zip");
  const exportedZip = await JSZip.loadAsync(await exportRes.arrayBuffer());
  assert.ok(exportedZip.file(".pi/bundle.json"));

  const multiExport = await fetch(`${base}/api/v1/exports`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items: [{ name: "http-plugin", version: "1.0.0" }] }),
  });
  assert.equal(multiExport.status, 200);
  const multi = await JSZip.loadAsync(await multiExport.arrayBuffer());
  assert.ok(multi.file("http-plugin/1.0.0/.pi/bundle.json"));

  // Invoke run + SSE events.
  const runRes = await jsonRequest(`${base}/api/v1/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ connectionId, purpose: "invoke", prompt: "hello TOOL" }),
  });
  assert.equal(runRes.status, 202, JSON.stringify(runRes.body));
  const runId = runRes.body.run.id;
  let run: any = null;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const current = await jsonRequest(`${base}/api/v1/runs/${runId}`);
    run = current.body.run;
    if (["succeeded", "failed", "cancelled", "needs-human"].includes(run.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(run.status, "succeeded");
  assert.equal(run.summary.finalText, "fake: hello TOOL");

  const sse = await fetch(`${base}/api/v1/runs/${runId}/events`);
  assert.equal(sse.status, 200);
  const sseText = await sse.text();
  assert.match(sseText, /"type":"run\.started"/);
  assert.match(sseText, /"type":"assistant\.message"/);
  assert.match(sseText, /"type":"run\.completed"/);

  // Test suite + runtime-test run + results.
  const suite = await jsonRequest(`${base}/api/v1/test-suites`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      spec: {
        schemaVersion: 1,
        name: "http-suite",
        cases: [
          { id: "one", prompt: "TOOL check", expect: [{ type: "tool_called", tool: "read" }, { type: "no_error" }] },
        ],
      },
    }),
  });
  assert.equal(suite.status, 201, JSON.stringify(suite.body));
  const suiteRun = await jsonRequest(`${base}/api/v1/test-suites/${suite.body.id}/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ connectionId }),
  });
  assert.equal(suiteRun.status, 202, JSON.stringify(suiteRun.body));
  let finishedSuite: any = null;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const current = await jsonRequest(`${base}/api/v1/runs/${suiteRun.body.run.id}`);
    finishedSuite = current.body.run;
    if (["succeeded", "failed", "cancelled", "needs-human"].includes(finishedSuite.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(finishedSuite.status, "succeeded", JSON.stringify(finishedSuite));
  const results = await jsonRequest(`${base}/api/v1/runs/${suiteRun.body.run.id}/results`);
  assert.equal(results.status, 200);
  assert.equal(results.body.results[0].verdict, "pass");

  const audit = await jsonRequest(`${base}/api/v1/audit?limit=10`);
  assert.equal(audit.status, 200);
  assert.ok(audit.body.events.length > 0);
});

test("optional API token protects endpoints while /health stays public", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "agenthub-http-auth-"));
  const server = await startServer({
    port: 0,
    host: "127.0.0.1",
    dataDir,
    masterKey: "http-test-master-key",
    apiToken: "test-token-123",
  });
  t.after(async () => {
    await server.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const health = await jsonRequest(`${server.url}/health`);
  assert.equal(health.status, 200);
  const denied = await jsonRequest(`${server.url}/api/v1/packages`);
  assert.equal(denied.status, 401);
  const allowed = await jsonRequest(`${server.url}/api/v1/packages`, {
    headers: { Authorization: "Bearer test-token-123" },
  });
  assert.equal(allowed.status, 200);
});
