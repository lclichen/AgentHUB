import assert from "node:assert/strict";
import test from "node:test";
import JSZip from "jszip";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HubService } from "../src/services/hub.ts";
import { FakeConnector } from "../src/connectors/fake.ts";
import { SecretVault } from "../src/vault/secrets.ts";

async function pluginZip(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    ".claude-plugin/plugin.json",
    JSON.stringify({
      name: "svc-plugin",
      displayName: "Service Plugin",
      version: "1.0.0",
      description: "Service test plugin",
      keywords: ["test", "service"],
    }),
  );
  zip.file("skills/demo/SKILL.md", "---\nname: demo\ndescription: Demo skill\n---\nBody\n");
  zip.file("commands/check.md", "---\ndescription: Run check\n---\nCheck things.\n");
  zip.file("AGENTS.md", "# Service rules\n");
  zip.file(".mcp.json", JSON.stringify({ mcpServers: { srv: { command: "node", args: ["server.js"] } } }));
  return zip.generateAsync({ type: "nodebuffer" });
}

function makeService(t: { after(fn: () => void): void }, dataDir: string): HubService {
  const service = new HubService({
    dataDir,
    masterKey: "test-master-key-123456",
    allowedImportRoots: [dataDir],
    allowFakeConnector: true,
    connectorFactory: (config) =>
      new FakeConnector({
        config,
        respond: async (input) => {
          if (input.prompt.includes("fixing an AgentHUB")) {
            return JSON.stringify({
              edits: [
                {
                  path: ".pi/skills/demo/SKILL.md",
                  content: "---\nname: demo\ndescription: Improved demo skill\n---\nBody updated\n",
                },
              ],
              summary: "improve skill description",
            });
          }
          return undefined;
        },
      }),
  });
  t.after(() => service.close());
  return service;
}

test("SecretVault encrypts and decrypts only with the same key", () => {
  const vault = new SecretVault("master-key-one-123456");
  const cipher = vault.encrypt("sk_secret_value");
  assert.notEqual(cipher, "sk_secret_value");
  assert.ok(!cipher.includes("sk_secret_value"));
  assert.equal(vault.decrypt(cipher), "sk_secret_value");
  const other = new SecretVault("master-key-two-123456");
  assert.throws(() => other.decrypt(cipher));
});

test("imports, validates, publishes, exports, and runs through the Hub service", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "agenthub-service-"));
  const service = makeService(t, dataDir);
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));

  const preview = await service.previewImportZip(await pluginZip(), { filename: "svc-plugin.zip", actor: "tester" });
  assert.equal(preview.validation.ok, true, JSON.stringify(preview.validation.issues));
  assert.equal(preview.import.packageName, "svc-plugin");
  assert.equal(preview.import.packageVersion, "1.0.0");
  assert.equal(preview.import.status, "previewed");

  const described = service.describeImport(preview.import.id);
  assert.equal(described.validation?.ok, true);

  const applied = service.applyImport(preview.import.id, { publish: true, actor: "tester" });
  assert.equal(applied.version.status, "published");
  assert.equal(applied.version.packageName, "svc-plugin");
  assert.equal(applied.version.version, "1.0.0");
  assert.match(applied.version.digest, /^[0-9a-f]{64}$/);
  assert.equal(service.getImport(preview.import.id)?.status, "applied");

  const listed = service.listPackages({ q: "service" });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].name, "svc-plugin");
  assert.deepEqual(listed[0].tags, ["service", "test"]);

  const detail = service.getVersionDetail("svc-plugin", "1.0.0");
  assert.ok(detail.files.includes(".pi/skills/demo/SKILL.md"));
  assert.equal(detail.validation.ok, true);
  const file = service.getVersionFile("svc-plugin", "1.0.0", ".pi/skills/demo/SKILL.md");
  assert.match(file.content ?? "", /Demo skill/);

  const validation = service.validateVersion("svc-plugin", "1.0.0", "tester");
  assert.equal(validation.ok, true);
  assert.equal(validation.summary.errors, 0);

  const exportOne = await service.exportVersionZip("svc-plugin", "1.0.0");
  assert.ok(exportOne.buffer.length > 0);
  const unzipped = await JSZip.loadAsync(exportOne.buffer);
  assert.ok(unzipped.file(".pi/bundle.json"));
  const exportMany = await service.exportPackagesZip([{ name: "svc-plugin", version: "1.0.0" }]);
  const many = await JSZip.loadAsync(exportMany.buffer);
  assert.ok(many.file("svc-plugin/1.0.0/.pi/bundle.json"));
  assert.ok(many.file("release.json"));

  // Same import reused after apply returns the existing version idempotently.
  const appliedAgain = service.applyImport(preview.import.id, { publish: true });
  assert.equal(appliedAgain.version.id, applied.version.id);
});

test("manages connection secrets without exposing plaintext and tests connections", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "agenthub-service-"));
  const service = makeService(t, dataDir);
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const created = service.createConnection(
    {
      name: "Test Agent",
      kind: "fake",
      baseUrl: "http://127.0.0.1:9999",
      apiKey: "sk_connection_secret",
      defaultProjectId: "proj-1",
      purposes: ["invoke", "assistant", "runtime-test", "fix", "validate"],
    },
    "tester",
  );
  assert.equal(created.hasKey, true);
  assert.equal(created.baseUrl, "http://127.0.0.1:9999");
  assert.equal("apiKey" in created, false);
  assert.equal(JSON.stringify(created).includes("sk_connection_secret"), false);
  const id = String(created.id);
  const health = await service.testConnection(id, "tester");
  assert.equal(health.ok, true);
  const updated = service.updateConnection(id, { name: "Renamed", apiKey: "sk_new_secret" });
  assert.equal(updated.name, "Renamed");
  assert.equal(JSON.stringify(updated).includes("sk_new_secret"), false);
  const cleared = service.updateConnection(id, { clearApiKey: true });
  assert.equal(cleared.hasKey, false);
  // Give it a key again for later run tests.
  service.updateConnection(id, { apiKey: "sk_connection_secret" });

  // Invalid base URLs are rejected.
  assert.throws(
    () => service.createConnection({ name: "bad", kind: "fake", baseUrl: "ftp://x" }),
    /baseUrl must use http or https/,
  );
});

test("runs invoke and runtime-test purposes with normalized events and test results", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "agenthub-service-"));
  const service = makeService(t, dataDir);
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const connection = service.createConnection({
    name: "Runner",
    kind: "fake",
    baseUrl: "http://127.0.0.1:9999",
    apiKey: "sk_runner",
    defaultProjectId: "proj-1",
  });
  const connectionId = String(connection.id);

  const run = service.createRun({ connectionId, purpose: "invoke", prompt: "hello TOOL" }, "tester");
  assert.equal(run.status, "queued");
  const finished = await service.waitForRun(run.id);
  assert.equal(finished.status, "succeeded");
  assert.equal(finished.summary?.finalText, "fake: hello TOOL");
  const events = service.listRunEvents(run.id);
  assert.ok(events.some((event) => event.type === "run.started"));
  assert.ok(events.some((event) => event.type === "tool.call"));
  assert.ok(events.some((event) => event.type === "assistant.message"));
  assert.equal(events.filter((event) => event.type === "run.completed").length, 1);

  const accepted = service.createTestSuite(
    {
      spec: {
        schemaVersion: 1,
        name: "fake-suite",
        cases: [
          {
            id: "tool-case",
            prompt: "TOOL list",
            expect: [
              { type: "output_contains", value: "fake:" },
              { type: "tool_called", tool: "read" },
              { type: "no_error" },
            ],
          },
          {
            id: "text-case",
            prompt: "plain",
            expect: [{ type: "output_contains", value: "fake: plain" }],
          },
        ],
      },
    },
    "tester",
  );
  const suiteRun = service.createRun({ connectionId, purpose: "runtime-test", testSuiteId: accepted.id }, "tester");
  const suiteDone = await service.waitForRun(suiteRun.id);
  assert.equal(suiteDone.status, "succeeded", JSON.stringify(suiteDone));
  assert.equal(suiteDone.summary?.verdict, "passed");
  const results = service.listTestResults(suiteRun.id);
  assert.equal(results.length, 2);
  assert.deepEqual(results.map((result) => result.verdict), ["pass", "pass"]);
  const suiteEvents = service.listRunEvents(suiteRun.id);
  assert.equal(suiteEvents.filter((event) => event.type === "run.completed").length, 1);
  assert.ok(suiteEvents.some((event) => event.type === "test.case.completed"));
});

test("proposes and applies an agent fix as a new version", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "agenthub-service-"));
  const service = makeService(t, dataDir);
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const preview = await service.previewImportZip(await pluginZip());
  service.applyImport(preview.import.id, { publish: true });
  const connection = service.createConnection({
    name: "Fixer",
    kind: "fake",
    baseUrl: "http://127.0.0.1:9999",
    apiKey: "sk_fixer",
    defaultProjectId: "proj-1",
  });
  const proposal = await service.createFixProposal("svc-plugin", "1.0.0", String(connection.id), "tester");
  assert.equal(proposal.status, "proposed");
  assert.ok(Array.isArray(proposal.edits));
  assert.equal((proposal.edits as unknown[]).length, 1);
  assert.equal((proposal.proposedReport as { ok?: boolean }).ok, true);

  const applied = service.applyFixProposal(String(proposal.id), { actor: "tester" });
  assert.equal(applied.version.version, "1.0.1");
  assert.equal(applied.version.status, "draft");
  const file = service.getVersionFile("svc-plugin", "1.0.1", ".pi/skills/demo/SKILL.md");
  assert.match(file.content ?? "", /Improved demo skill/);
  assert.equal(service.getVersionDetail("svc-plugin", "1.0.1").validation.ok, true);
  const oldFile = service.getVersionFile("svc-plugin", "1.0.0", ".pi/skills/demo/SKILL.md");
  assert.match(oldFile.content ?? "", /Demo skill/);
});
