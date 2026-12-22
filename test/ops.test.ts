import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server/app.ts";

test("health, admin status and audit retention work for local admin", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "agenthub-ops-"));
  const first = await startServer({
    port: 0,
    host: "127.0.0.1",
    dataDir,
    masterKey: "ops-test-master-key",
    authDisabled: true,
    seedBuiltins: false,
    auditRetentionDays: 30,
  });
  const health = await fetch(`${first.url}/health`);
  assert.equal(health.status, 200);
  const healthBody: any = await health.json();
  assert.equal(healthBody.name, "agenthub");
  assert.equal(healthBody.version, "0.3.0");
  assert.equal(typeof healthBody.uptimeSeconds, "number");
  assert.ok(healthBody.time);

  const statusRes = await fetch(`${first.url}/api/v1/admin/status`);
  assert.equal(statusRes.status, 200);
  const status: any = await statusRes.json();
  assert.equal(status.service.version, "0.3.0");
  assert.equal(status.auditRetentionDays, 30);
  assert.equal(status.apkg.available, false);
  assert.equal(status.auth.authDisabled, true);
  assert.equal(status.share.originsConfigured, 0);
  assert.equal(typeof status.counts.packages, "number");
  assert.equal(status.reviews.unreviewed, 0);

  // Insert an old audit row, then restart: startup retention must prune only the old row.
  const oldAt = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString();
  first.hub.store.db
    .prepare("INSERT INTO audit_events(id, at, actor, action, target_type, target_id, outcome, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run("old-audit-row", oldAt, "tester", "old.action", null, null, "success", null);
  first.hub.store.recordAudit({ actor: "tester", action: "recent.action" });
  await first.close();

  const second = await startServer({
    port: 0,
    host: "127.0.0.1",
    dataDir,
    masterKey: "ops-test-master-key",
    authDisabled: true,
    seedBuiltins: false,
    auditRetentionDays: 30,
  });
  t.after(async () => {
    await second.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const events = second.hub.listAudit(100);
  assert.equal(events.some((event) => event.id === "old-audit-row"), false);
  assert.equal(events.some((event) => event.action === "recent.action"), true);
});
