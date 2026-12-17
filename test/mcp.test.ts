import assert from "node:assert/strict";
import test from "node:test";
import { importDirectory } from "../src/importer/index.ts";
import { makeTempDir, writeTree } from "./helpers.ts";

function mcpOf(result: ReturnType<typeof importDirectory>): Record<string, any> {
  const file = result.draft.files.find((entry) => entry.path === ".pi/mcp.json");
  assert.ok(file, "draft has .pi/mcp.json");
  return JSON.parse(String(file.content));
}

test("imports .mcp.json and maps Claude transport/type fields", (t) => {
  const temp = makeTempDir();
  t.after(temp.cleanup);
  writeTree(temp.root, {
    ".mcp.json": JSON.stringify({
      mcpServers: {
        remote: { type: "http", url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer ${TOKEN}" } },
        local: { type: "stdio", command: "node", args: ["server.js"], env: { A: "1" }, alwaysLoad: true },
        broken: { args: ["no-command"] },
      },
    }),
  });
  const result = importDirectory(temp.root);
  assert.equal(result.report.detectedFormat, "mcp-config");
  const mcp = mcpOf(result);
  assert.equal(mcp.mcpServers.remote.transport, "http");
  assert.deepEqual(mcp.mcpServers.remote.headers, { Authorization: "Bearer ${TOKEN}" });
  assert.equal(mcp.mcpServers.local.command, "node");
  assert.equal(mcp.mcpServers.local.transport, undefined);
  assert.equal(mcp.mcpServers.broken, undefined);
  assert.ok(result.report.findings.some((finding) => finding.code === "mcp-field-dropped"),
  );
  assert.ok(result.report.findings.some((finding) => finding.code === "mcp-server-invalid"));
  assert.equal(result.report.requiresReview, true);
});

test("imports MCP Registry server.json remotes and flags packages as manual", (t) => {
  const temp = makeTempDir();
  t.after(temp.cleanup);
  writeTree(temp.root, {
    "server.json": JSON.stringify({
      name: "io.github.acme/demo-mcp",
      title: "Demo MCP",
      description: "Demo remote server",
      version: "2.0.0",
      remotes: [
        { type: "streamable-http", url: "https://mcp.acme.example/http" },
        { type: "sse", url: "https://mcp.acme.example/sse", headers: [{ name: "X-Key", value: "abc" }] },
      ],
      packages: [{ registryType: "npm", identifier: "@acme/demo-mcp", version: "2.0.0" }],
    }),
  });
  const result = importDirectory(temp.root);
  assert.equal(result.report.detectedFormat, "mcp-registry");
  assert.equal(result.draft.package.name, "io.github.acme-demo-mcp");
  assert.equal(result.draft.package.title, "Demo MCP");
  assert.equal(result.draft.package.version, "2.0.0");
  const mcp = mcpOf(result);
  assert.equal(mcp.mcpServers["demo-mcp"].url, "https://mcp.acme.example/http");
  assert.equal(mcp.mcpServers["demo-mcp"].transport, undefined);
  assert.equal(mcp.mcpServers["demo-mcp-2"].transport, "sse");
  assert.equal(mcp.mcpServers["demo-mcp-2"].headers["X-Key"], "abc");
  assert.ok(result.report.unsupported.some((entry) => entry.path === "packages[0]"));
  assert.ok(result.report.findings.some((finding) => finding.code === "mcp-registry-package-needs-manual-mapping"));
  assert.equal(result.report.requiresReview, true);
});
