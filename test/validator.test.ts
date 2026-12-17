import assert from "node:assert/strict";
import test from "node:test";
import { validateBundleDirectoryFull, validateBundleDraft } from "../src/validators/bundle.ts";
import type { CanonicalBundleDraft } from "../src/importer/types.ts";

function baseDraft(overrides: Partial<CanonicalBundleDraft> = {}): CanonicalBundleDraft {
  return {
    format: "internal-bundle",
    package: { name: "demo", title: "Demo", version: "1.0.0", installTarget: "slot" },
    files: [
      { path: ".pi/skills/demo/SKILL.md", content: "---\nname: demo\ndescription: Demo skill\n---\nBody\n" },
      { path: "AGENTS.md", content: "# Rules\n" },
    ],
    ...overrides,
  };
}

test("accepts a valid bundle draft", () => {
  const report = validateBundleDraft(baseDraft());
  assert.equal(report.ok, true, JSON.stringify(report.issues));
  assert.equal(report.summary.errors, 0);
});

test("flags invalid MCP configs and unresolved Claude placeholders", () => {
  const report = validateBundleDraft(
    baseDraft({
      files: [
        {
          path: ".pi/mcp.json",
          content: JSON.stringify({
            mcpServers: {
              good: { command: "node", args: ["x.js"], env: { A: "1" } },
              badName: { args: ["no-endpoint"] },
              claude: { url: "https://x", headers: { X: "${CLAUDE_PLUGIN_ROOT}" } },
            },
          }),
        },
      ],
    }),
  );
  assert.equal(report.ok, false);
  const codes = report.issues.map((issue) => `${issue.code}:${issue.path ?? ""}`);
  assert.ok(codes.some((code) => code.startsWith("mcp-server-invalid:.pi/mcp.json#mcpServers.badName")));
  assert.ok(codes.some((code) => code.startsWith("mcp-claude-placeholder:.pi/mcp.json#mcpServers.claude")));
});

test("flags missing skill metadata, reserved config paths, credentials, and denied paths", () => {
  const report = validateBundleDraft(
    baseDraft({
      package: {
        ...baseDraft().package,
        configFiles: [".pi/bundle.json", ".pi/settings.json", ".pi/extensions/x/config.json", ".pi/extensions/x/package.json"],
      },
      files: [
        { path: ".pi/skills/bad/SKILL.md", content: "---\nname: bad\n---\n" },
        { path: ".pi/bundles/slot/x.txt", content: "x" },
        { path: "auth.json", content: "{}" },
        { path: "src/index.ts", content: "x" },
        { path: ".pi/.env", content: "SECRET=1" },
      ],
    }),
  );
  assert.equal(report.ok, false);
  const codes = report.issues.map((issue) => issue.code);
  assert.ok(codes.includes("skill-description-missing"));
  assert.ok(codes.includes("bundle-config-file-invalid"));
  assert.ok(codes.includes("bundle-path-denied"));
  assert.ok(codes.includes("bundle-credential-file"));
  assert.ok(codes.includes("bundle-path-outside-layout"));
});

test("flags extension package.json errors and models.json legacy shape", () => {
  const report = validateBundleDraft(
    baseDraft({
      files: [
        { path: ".pi/models.json", content: JSON.stringify({ modelList: [] }) },
        { path: ".pi/extensions/demo/package.json", content: "{not json" },
      ],
    }),
  );
  assert.equal(report.ok, false);
  const codes = report.issues.map((issue) => issue.code);
  assert.ok(codes.includes("models-config-invalid"));
  assert.ok(codes.includes("json-invalid"));
});

test("validateBundleDraft reports summary counts", () => {
  const report = validateBundleDraft(baseDraft());
  assert.equal(report.summary.files, 2);
  assert.ok(report.summary.bytes > 0);
  assert.equal(report.issues.filter((issue) => issue.severity === "error").length, report.summary.errors);
});

void validateBundleDirectoryFull;
