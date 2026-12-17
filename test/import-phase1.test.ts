import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import JSZip from "jszip";
import {
  findZipSymlinkEntries,
  importDirectory,
  importMarketplace,
  importZipBuffer,
} from "../src/importer/index.ts";
import { ImportError } from "../src/importer/types.ts";
import { makeTempDir, writeTree } from "./helpers.ts";

async function zipOf(files: Record<string, string>, options: { wrapper?: string } = {}): Promise<Buffer> {
  const zip = new JSZip();
  for (const [path, content] of Object.entries(files)) {
    zip.file(options.wrapper ? `${options.wrapper}/${path}` : path, content, {
      date: new Date("2020-01-01T00:00:00Z"),
    });
  }
  return zip.generateAsync({ type: "nodebuffer" });
}

test("imports a wrapped zip, strips the wrapper and records the source digest", async () => {
  const buffer = await zipOf(
    {
      ".claude-plugin/plugin.json": JSON.stringify({
        name: "zip-plugin",
        displayName: "Zip Plugin",
        version: "1.0.0",
        description: "from zip",
      }),
      "skills/zip-skill/SKILL.md": "---\nname: zip-skill\ndescription: Zip skill\n---\nBody\n",
      "AGENTS.md": "# Zip instructions\n",
    },
    { wrapper: "zip-plugin-main" },
  );
  const result = await importZipBuffer(buffer, { filename: "zip-plugin.zip" });
  assert.equal(result.report.detectedFormat, "claude-plugin");
  assert.equal(result.draft.package.name, "zip-plugin");
  assert.equal(result.draft.package.title, "Zip Plugin");
  assert.deepEqual(
    result.draft.files.map((file) => file.path).sort(),
    [".pi/skills/zip-skill/SKILL.md", "AGENTS.md"],
  );
  assert.equal(result.report.source.path, "zip-plugin.zip");
  assert.match(result.report.source.digest ?? "", /^sha256:[0-9a-f]{64}$/);
  assert.ok(result.report.findings.some((finding) => finding.code === "zip-wrapper-removed"));
});

test("rejects unsafe zip entries and enforces zip limits", async () => {
  const traversal = await zipOf({ "../escape.txt": "x" });
  await assert.rejects(() => importZipBuffer(traversal), /Unsafe zip entry|unsafe bundle path|invalid bundle path/i);

  const two = await zipOf({ "a.txt": "a", "b.txt": "b" });
  await assert.rejects(() => importZipBuffer(two, { maxEntries: 1 }), /limit is 1/);
  await assert.rejects(() => importZipBuffer(two, { maxTotalBytes: 1 }), /expanded size exceeds/);
  await assert.rejects(() => importZipBuffer(new Uint8Array([1, 2, 3])), /Invalid zip archive/);
});

test("findZipSymlinkEntries returns [] for ordinary zips", async () => {
  const buffer = await zipOf({ "a.txt": "hello" });
  assert.deepEqual(findZipSymlinkEntries(buffer), []);
});

test("imports local marketplace plugins and skips external/missing sources explicitly", (t) => {
  const temp = makeTempDir();
  t.after(temp.cleanup);
  writeTree(temp.root, {
    ".claude-plugin/marketplace.json": JSON.stringify({
      name: "acme-market",
      owner: "acme",
      plugins: [
        { name: "demo", source: "./plugins/demo" },
        { name: "remote", source: { source: "github", repo: "acme/remote" } },
        { name: "missing", source: "./plugins/missing" },
      ],
    }),
    "plugins/demo/.claude-plugin/plugin.json": JSON.stringify({
      name: "demo-plugin",
      title: "ignored",
      version: "0.2.0",
      description: "Demo",
    }),
    "plugins/demo/skills/demo/SKILL.md": "---\nname: demo\ndescription: Demo skill\n---\n",
  });
  const result = importMarketplace(temp.root);
  assert.equal(result.marketplace.name, "acme-market");
  assert.equal(result.marketplace.pluginCount, 3);
  assert.equal(result.entries.length, 3);
  const byName = new Map(result.entries.map((entry) => [entry.name, entry]));
  assert.equal(byName.get("demo")?.status, "imported");
  assert.equal(byName.get("demo")?.result?.draft.package.name, "demo-plugin");
  assert.equal(byName.get("remote")?.status, "skipped");
  assert.equal(byName.get("remote")?.sourceKind, "external");
  assert.equal(byName.get("missing")?.status, "failed");
  assert.equal(byName.get("missing")?.sourceKind, "invalid");
  assert.ok(result.warnings.some((warning) => warning.includes("remote")));
});

test("imports an APM package with local skills, inline MCP, and external dependency warnings", (t) => {
  const temp = makeTempDir();
  t.after(temp.cleanup);
  writeTree(temp.root, {
    "apm.yml": [
      "name: apm-demo",
      "version: 1.4.0",
      "description: APM demo bundle",
      "targets: [claude, pi]",
      "dependencies:",
      "  apm:",
      "    - path: ./local-skill",
      "    - git: https://example.com/acme/remote.git",
      "  mcp:",
      "    inline:",
      "      command: node",
      "      args: [server.js]",
      "      env:",
      "        MODE: test",
    ].join("\n"),
    "apm.lock.yaml": "dependencies: []\n",
    "apm-policy.yml": "rules: []\n",
    "skills/top-skill/SKILL.md": "---\nname: top-skill\ndescription: Top level skill\n---\nBody\n",
    "local-skill/SKILL.md": "---\nname: local-skill\ndescription: Local dependency skill\n---\nBody\n",
    ".mcp.json": JSON.stringify({ mcpServers: { remote: { type: "http", url: "https://mcp.example.com" } } }),
    "README.md": "# APM demo\n",
  });
  const result = importDirectory(temp.root);
  assert.equal(result.report.detectedFormat, "apm");
  assert.equal(result.draft.package.name, "apm-demo");
  assert.equal(result.draft.package.version, "1.4.0");
  assert.deepEqual(result.draft.package.tags, undefined);
  const paths = result.draft.files.map((file) => file.path).sort();
  assert.ok(paths.includes(".pi/skills/top-skill/SKILL.md"));
  assert.ok(paths.includes(".pi/skills/local-skill/SKILL.md"));
  assert.ok(paths.includes(".pi/mcp.json"));
  assert.ok(paths.includes("readme.md"));
  assert.ok(!paths.includes("apm.yml"));
  assert.ok(!paths.some((path) => path.includes("apm.lock") || path.includes("apm-policy")));
  const mcp = JSON.parse(String(result.draft.files.find((file) => file.path === ".pi/mcp.json")?.content));
  assert.equal(mcp.mcpServers.remote.url, "https://mcp.example.com");
  assert.equal(mcp.mcpServers.inline.command, "node");
  assert.ok(result.report.findings.some((finding) => finding.code === "apm-external-dependency"));
  assert.ok(result.report.unsupported.some((entry) => entry.what.includes("git")));
  assert.ok(result.report.findings.some((finding) => finding.code === "apm-lock-noted"));
  assert.ok(result.report.findings.some((finding) => finding.code === "apm-policy-noted"));
  assert.equal(result.report.requiresReview, true);
});

test("rejects APM local paths that escape the package root", (t) => {
  const temp = makeTempDir();
  t.after(temp.cleanup);
  writeTree(temp.root, {
    "apm.yml": "name: bad\nversion: 1.0.0\ndependencies:\n  apm:\n    - path: ../../outside\n",
  });
  const result = importDirectory(temp.root);
  assert.ok(result.report.findings.some((finding) => finding.code === "apm-external-dependency"));
});

void mkdirSync;
void writeFileSync;
void join;
void ImportError;

test("re-imports an already canonical internal bundle", async (t) => {
  const temp = makeTempDir();
  t.after(temp.cleanup);
  writeTree(temp.root, {
    ".pi/bundle.json": JSON.stringify({ name: "canon", title: "Canonical", version: "1.0.0", source: { format: "x" } }),
    ".pi/skills/canon/SKILL.md": "---\nname: canon\ndescription: Canon skill\n---\n",
    "AGENTS.md": "rules",
  });
  const zip = await zipOf({
    ".pi/bundle.json": JSON.stringify({ name: "canon", title: "Canonical", version: "1.0.0" }),
    ".pi/skills/canon/SKILL.md": "---\nname: canon\ndescription: Canon skill\n---\n",
  });
  const result = await importZipBuffer(zip);
  assert.equal(result.report.detectedFormat, "internal-bundle");
  assert.equal(result.draft.package.name, "canon");
  assert.ok(result.draft.files.some((file) => file.path === ".pi/skills/canon/SKILL.md"));
});
