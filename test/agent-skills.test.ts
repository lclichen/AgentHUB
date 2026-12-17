import assert from "node:assert/strict";
import test from "node:test";
import { importDirectory } from "../src/importer/index.ts";
import { makeTempDir, writeTree } from "./helpers.ts";

test("imports a single root SKILL.md with its supporting files", (t) => {
  const temp = makeTempDir();
  t.after(temp.cleanup);
  writeTree(temp.root, {
    "SKILL.md": [
      "---",
      "name: demo-skill",
      "description: Demo skill for importing",
      "allowed-tools: Read, Grep",
      "context: fork",
      "---",
      "# Demo",
      "Body text.",
      "",
    ].join("\n"),
    "references/guide.md": "# Guide\n",
    "scripts/run.sh": "echo hi\n",
  });

  const result = importDirectory(temp.root);
  assert.equal(result.report.detectedFormat, "agent-skill");
  assert.equal(result.draft.package.name, "demo-skill");
  assert.equal(result.draft.package.title, "demo-skill");
  assert.equal(result.draft.package.description, "Demo skill for importing");
  assert.equal(result.draft.package.version, "0.0.0");
  const paths = result.draft.files.map((file) => file.path).sort();
  assert.deepEqual(paths, [
    ".pi/skills/demo-skill/SKILL.md",
    ".pi/skills/demo-skill/references/guide.md",
    ".pi/skills/demo-skill/scripts/run.sh",
  ]);
  assert.ok(result.report.findings.some((finding) => finding.code === "skill-extension-fields-needs-review"));
  assert.ok(result.report.adapted.some((entry) => entry.what.includes("context")));
  assert.equal(result.report.requiresReview, true);
});

test("imports multiple skill directories into one bundle and renames collisions", (t) => {
  const temp = makeTempDir();
  t.after(temp.cleanup);
  writeTree(temp.root, {
    "alpha/SKILL.md": "---\nname: alpha\ndescription: Alpha skill\n---\nBody\n",
    "beta/SKILL.md": "---\nname: beta\ndescription: Beta skill\n---\nBody\n",
    "gamma/SKILL.md": "---\nname: alpha\ndescription: Duplicate name\n---\nBody\n",
  });

  const result = importDirectory(temp.root);
  assert.equal(result.report.detectedFormat, "agent-skill");
  assert.equal(result.draft.package.name, temp.root.split(/[\\/]/).pop());
  const paths = result.draft.files.map((file) => file.path).sort();
  assert.ok(paths.includes(".pi/skills/alpha/SKILL.md"));
  assert.ok(paths.includes(".pi/skills/beta/SKILL.md"));
  assert.ok(paths.includes(".pi/skills/alpha-2/SKILL.md"));
  assert.ok(result.report.findings.some((finding) => finding.code === "skill-name-collision"));
});

test("supports a single skill nested in a wrapper directory", (t) => {
  const temp = makeTempDir();
  t.after(temp.cleanup);
  writeTree(temp.root, {
    "wrapped/SKILL.md": "---\nname: wrapped-skill\ndescription: Wrapped\n---\nBody\n",
  });
  const result = importDirectory(temp.root);
  assert.equal(result.draft.package.name, "wrapped-skill");
  const paths = result.draft.files.map((file) => file.path);
  assert.deepEqual(paths, [".pi/skills/wrapped-skill/SKILL.md"]);
});

test("rejects a directory without SKILL.md", (t) => {
  const temp = makeTempDir();
  t.after(temp.cleanup);
  writeTree(temp.root, { "notes.md": "nothing here" });
  assert.throws(() => importDirectory(temp.root, { format: "agent-skill" }), /SKILL\.md/i);
});
