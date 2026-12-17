import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { detectFormat, importDirectory, writeBundleDraft } from "../src/importer/index.ts";
import { validateBundleDirectory } from "../src/validate.ts";
import { makeTempDir, writeTree } from "./helpers.ts";

function pluginFixture(): Record<string, string> {
  return {
    ".claude-plugin/plugin.json": JSON.stringify({
      name: "Acme Review Plugin",
      displayName: "Acme Review",
      version: "1.2.3",
      description: "Review helper for pull requests",
      keywords: ["review", "quality"],
      dependencies: ["node>=20"],
      mcpServers: { inline: { command: "npx", args: ["-y", "@acme/mcp"] } },
      userConfig: { apiKey: { type: "string", required: true } },
      hooks: { SessionStart: [] },
    }),
    "skills/review/SKILL.md": "---\nname: review\ndescription: Review changes systematically\n---\n# Review\n",
    "commands/check.md": "---\ndescription: Run a checklist\n---\nCheck the working tree.\n",
    "agents/helper.md": "---\nname: helper\ndescription: Helps with checks\n---\nHelp the user.\n",
    "AGENTS.md": "# Acme instructions\n",
    "README.md": "# Acme plugin\n",
    ".mcp.json": JSON.stringify({
      mcpServers: {
        fs: {
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-filesystem", "${CLAUDE_PLUGIN_ROOT}/data"],
          env: { ROOT: "data" },
          type: "stdio",
          alwaysLoad: true,
        },
      },
    }),
    "hooks/hooks.json": "{}",
    "extra/note.txt": "unmapped",
  };
}

test("detects and imports a Claude Code plugin into canonical bundle paths", (t) => {
  const temp = makeTempDir();
  t.after(temp.cleanup);
  writeTree(temp.root, pluginFixture());

  assert.equal(detectFormat(temp.root), "claude-plugin");
  const result = importDirectory(temp.root);

  assert.equal(result.report.detectedFormat, "claude-plugin");
  assert.equal(result.draft.package.name, "Acme-Review-Plugin");
  assert.equal(result.draft.package.title, "Acme Review");
  assert.equal(result.draft.package.version, "1.2.3");
  assert.equal(result.draft.package.source?.format, "claude-code-plugin");
  assert.deepEqual(result.draft.package.tags, ["review", "quality"]);
  assert.deepEqual(result.draft.package.dependencies, ["node>=20"]);

  const paths = result.draft.files.map((file) => file.path).sort();
  assert.ok(paths.includes(".pi/skills/review/SKILL.md"));
  assert.ok(paths.includes(".pi/prompts/check.md"));
  assert.ok(paths.includes(".pi/agents/helper.md"));
  assert.ok(paths.includes(".pi/mcp.json"));
  assert.ok(paths.includes("AGENTS.md"));
  assert.ok(paths.includes("readme.md"));
  assert.ok(!paths.some((path) => path.startsWith("hooks/") || path.startsWith(".claude-plugin/")));

  const mcp = JSON.parse(String(result.draft.files.find((file) => file.path === ".pi/mcp.json")?.content));
  assert.ok(mcp.mcpServers.inline);
  assert.ok(mcp.mcpServers.fs);
  assert.equal(mcp.mcpServers.fs.env.ROOT, "data");
  assert.equal(mcp.mcpServers.fs.alwaysLoad, undefined);

  const codes = result.report.findings.map((finding) => finding.code);
  assert.ok(codes.includes("claude-capability-unsupported"));
  assert.ok(codes.includes("claude-user-config-needs-review"));
  assert.ok(codes.includes("mcp-field-dropped"));
  assert.ok(codes.includes("mcp-claude-placeholder-needs-review"));
  assert.ok(result.report.unsupported.some((entry) => entry.path === "extra/note.txt"));
  assert.equal(result.report.requiresReview, true);

  const out = join(temp.root, "out");
  const written = writeBundleDraft(result.draft, out);
  assert.ok(written.filesWritten.includes(".pi/bundle.json"));
  assert.ok(existsSync(join(out, ".pi", "skills", "review", "SKILL.md")));
  assert.ok(!existsSync(join(out, "hooks", "hooks.json")));
  const declaration = JSON.parse(readFileSync(join(out, ".pi", "bundle.json"), "utf8"));
  assert.equal(declaration.name, "Acme-Review-Plugin");
  assert.equal(declaration.source.format, "claude-code-plugin");

  const validation = validateBundleDirectory(out);
  assert.equal(validation.ok, true, validation.problems.join("; "));
});
