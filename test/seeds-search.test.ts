import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HubService } from "../src/services/hub.ts";
import { startServer } from "../src/server/app.ts";

test("seeds the built-in bundle catalog idempotently and searches it", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "agenthub-seeds-"));
  const service = new HubService({
    dataDir,
    masterKey: "seed-test-master-key",
    builtinSeedsDir: join(process.cwd(), "seeds"),
  });
  t.after(() => {
    service.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const first = service.seedBuiltins();
  assert.deepEqual(first.failed, []);
  assert.equal(first.loaded.length, 8);
  assert.ok(first.loaded.some((item) => item.name === "office-presentations"));
  assert.ok(first.loaded.some((item) => item.name === "web-ui-tester"));
  assert.ok(first.loaded.some((item) => item.name === "agenthub-publisher"));

  const second = service.seedBuiltins();
  assert.equal(second.loaded.length, 0);
  assert.equal(second.skipped.length, 8);

  const ppt = service.searchPackages({ q: "PPT", limit: 5 });
  assert.equal(ppt.items[0].name, "office-presentations");
  assert.equal(ppt.items[0].latestStatus, "published");
  assert.ok(Array.isArray(ppt.items[0].prompts));
  assert.ok(Array.isArray(ppt.items[0].skills));
  assert.ok(ppt.items[0].skills.includes("pptx"));
  assert.equal(typeof ppt.items[0].whenToUse, "string");
  assert.ok(Number(ppt.items[0].score) > 0);

  const chinese = service.searchPackages({ q: "幻灯片" });
  assert.equal(chinese.items[0].name, "office-presentations");

  const excel = service.searchPackages({ q: "Excel" });
  assert.equal(excel.items[0].name, "office-spreadsheets");

  const web = service.searchPackages({ q: "Web 测试" });
  assert.equal(web.items[0].name, "web-ui-tester");

  const reviewer = service.searchPackages({ q: "配置包检查" });
  assert.equal(reviewer.items[0].name, "bundle-reviewer");

  const all = service.listPackages();
  assert.ok(all.length >= 7);
  const pdf = all.find((item) => item.name === "pdf-toolkit");
  assert.ok(pdf);
  assert.ok((pdf.tags as string[]).includes("pdf"));
});

test("HTTP server seeds built-ins on startup and exposes search endpoints", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "agenthub-seeds-http-"));
  const server = await startServer({
    port: 0,
    host: "127.0.0.1",
    dataDir,
    masterKey: "seed-test-master-key",
    builtinSeedsDir: join(process.cwd(), "seeds"),
  });
  t.after(async () => {
    await server.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const search = await fetch(`${server.url}/api/v1/search?q=${encodeURIComponent("PPT")}&limit=5`);
  assert.equal(search.status, 200);
  const payload = (await search.json()) as any;
  assert.equal(payload.query, "PPT");
  assert.ok(payload.total >= 1);
  assert.equal(payload.items[0].name, "office-presentations");

  const alias = await fetch(`${server.url}/api/v1/packages/search?q=Excel`);
  assert.equal(alias.status, 200);
  const aliasPayload = (await alias.json()) as any;
  assert.equal(aliasPayload.items[0].name, "office-spreadsheets");

  const detail = await fetch(`${server.url}/api/v1/packages/office-presentations`);
  assert.equal(detail.status, 200);
  const detailPayload = (await detail.json()) as any;
  assert.equal(detailPayload.package.title, "演示文稿设计（PPT）");
});
